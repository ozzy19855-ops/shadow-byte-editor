//! Background media jobs on two lanes: `heavy` (proxy transcodes, one at a
//! time) and `light` (waveforms and thumbnails) so a long transcode never
//! holds up the waveform of the next import. Workers are plain threads and
//! the ffmpeg children run below normal priority.

use super::transcode;
use crate::process::Tools;
use serde::Serialize;
use std::collections::{HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum JobKind {
    Proxy,
    Waveform,
    Thumbnail,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum JobState {
    Queued,
    Running,
    Done,
    Failed,
}

#[derive(Debug, Clone)]
pub struct Job {
    pub asset_id: String,
    pub kind: JobKind,
    pub input: PathBuf,
    pub output: PathBuf,
    pub duration_sec: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobEvent {
    pub asset_id: String,
    pub job: JobKind,
    pub state: JobState,
    pub progress: f64,
    pub path: Option<String>,
    pub error: Option<String>,
}

pub type Emit = Arc<dyn Fn(JobEvent) + Send + Sync>;

#[derive(Default)]
struct Lane {
    queue: Mutex<VecDeque<Job>>,
    cv: Condvar,
}

pub struct JobQueue {
    heavy: Arc<Lane>,
    light: Arc<Lane>,
    pending: Arc<Mutex<HashSet<(String, JobKind)>>>,
    shutdown: Arc<AtomicBool>,
    emit: Emit,
    workers: Mutex<Vec<std::thread::JoinHandle<()>>>,
}

impl JobQueue {
    pub fn new(tools: Option<Tools>, emit: Emit) -> Self {
        let q = Self {
            heavy: Arc::default(),
            light: Arc::default(),
            pending: Arc::default(),
            shutdown: Arc::new(AtomicBool::new(false)),
            emit,
            workers: Mutex::default(),
        };
        let mut workers = q.workers.lock().unwrap();
        for (name, lane) in [("sbe-proxy", q.heavy.clone()), ("sbe-analysis", q.light.clone())] {
            let (pending, shutdown, emit, tools) = (q.pending.clone(), q.shutdown.clone(), q.emit.clone(), tools.clone());
            workers.push(
                std::thread::Builder::new()
                    .name(name.into())
                    .spawn(move || worker(lane, pending, shutdown, emit, tools))
                    .expect("spawn media worker"),
            );
        }
        drop(workers);
        q
    }

    /// Queues a job unless the same asset already has that job pending.
    pub fn push(&self, job: Job) -> bool {
        if !self.pending.lock().unwrap().insert((job.asset_id.clone(), job.kind)) {
            return false;
        }
        (self.emit)(JobEvent { asset_id: job.asset_id.clone(), job: job.kind, state: JobState::Queued, progress: 0.0, path: None, error: None });
        let lane = if job.kind == JobKind::Proxy { &self.heavy } else { &self.light };
        lane.queue.lock().unwrap().push_back(job);
        lane.cv.notify_one();
        true
    }

    pub fn is_pending(&self, asset_id: &str, kind: JobKind) -> bool {
        self.pending.lock().unwrap().contains(&(asset_id.to_string(), kind))
    }

    /// Stops workers and kills any running ffmpeg child.
    pub fn shutdown(&self) {
        self.shutdown.store(true, Ordering::SeqCst);
        for lane in [&self.heavy, &self.light] {
            lane.queue.lock().unwrap().clear();
            lane.cv.notify_all();
        }
        for h in self.workers.lock().unwrap().drain(..) {
            let _ = h.join();
        }
    }
}

fn worker(lane: Arc<Lane>, pending: Arc<Mutex<HashSet<(String, JobKind)>>>, shutdown: Arc<AtomicBool>, emit: Emit, tools: Option<Tools>) {
    loop {
        let job = {
            let mut q = lane.queue.lock().unwrap();
            loop {
                if shutdown.load(Ordering::SeqCst) {
                    return;
                }
                if let Some(j) = q.pop_front() {
                    break j;
                }
                q = lane.cv.wait(q).unwrap();
            }
        };

        let event = |state, progress, path: Option<String>, error: Option<String>| JobEvent { asset_id: job.asset_id.clone(), job: job.kind, state, progress, path, error };
        emit(event(JobState::Running, 0.0, None, None));

        let result = match &tools {
            None => Err("ffmpeg was not found next to the app or on PATH".to_string()),
            Some(t) => {
                if let Some(dir) = job.output.parent() {
                    let _ = std::fs::create_dir_all(dir);
                }
                match job.kind {
                    JobKind::Proxy => {
                        let mut last = Instant::now() - Duration::from_secs(1);
                        let mut report = |p: f64| {
                            if last.elapsed() >= Duration::from_millis(200) && p < 1.0 {
                                last = Instant::now();
                                emit(event(JobState::Running, p, None, None));
                            }
                        };
                        transcode::proxy(&t.ffmpeg, &job.input, &job.output, job.duration_sec, &shutdown, &mut report)
                    }
                    JobKind::Waveform => transcode::waveform(&t.ffmpeg, &job.input, &job.output, &shutdown),
                    JobKind::Thumbnail => transcode::thumbnail(&t.ffmpeg, &job.input, &job.output, job.duration_sec),
                }
            }
        };

        pending.lock().unwrap().remove(&(job.asset_id.clone(), job.kind));
        if shutdown.load(Ordering::SeqCst) {
            return;
        }
        match result {
            Ok(()) => emit(event(JobState::Done, 1.0, Some(job.output.to_string_lossy().into_owned()), None)),
            Err(e) => emit(event(JobState::Failed, 0.0, None, Some(e))),
        }
    }
}
