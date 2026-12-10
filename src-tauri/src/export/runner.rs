//! Runs the export: optional loudness analysis pass, then the render pass,
//! streaming `-progress pipe:1` back as events. A GPU encoder that fails
//! before producing a frame is retried once on the CPU encoder.

use super::compiler::{self, Loudness, Plan, TextBurn};
use super::{is_hardware, loudness, software_for, ExportSettings};
use crate::model::Project;
use crate::process::{background, hidden, Tools};
use serde::Serialize;
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Loudness,
    Render,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub phase: Phase,
    pub progress: f64,
    pub fps: f64,
    pub speed: f64,
    pub eta_sec: Option<f64>,
    pub elapsed_sec: f64,
    pub encoder: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Done {
    pub output: String,
    pub bytes: u64,
    pub elapsed_sec: f64,
    pub encoder: String,
    pub fell_back: bool,
    pub measured_lufs: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    pub error: String,
    pub log: String,
}

pub struct Request {
    pub tools: Tools,
    pub project: Project,
    pub settings: ExportSettings,
    pub encoder: String,
    pub ass: Option<(PathBuf, PathBuf)>,
    pub work_dir: PathBuf,
}

/// Major version from `ffmpeg -version`; dev builds ("N-…") count as new.
pub fn ffmpeg_major(ffmpeg: &Path) -> u32 {
    let out = hidden(ffmpeg).arg("-version").output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
    let ver = out.split_whitespace().nth(2).unwrap_or("").trim_start_matches('n');
    if ver.starts_with('N') {
        return 99;
    }
    ver.split(|c: char| !c.is_ascii_digit()).next().and_then(|d| d.parse().ok()).unwrap_or(7)
}

fn partial_path(out: &Path) -> PathBuf {
    let stem = out.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "export".into());
    out.with_file_name(format!("{stem}.partial.mp4"))
}

struct Ran {
    stderr: String,
}

/// What a single ffmpeg pass reports progress against.
struct Pass<'a> {
    phase: Phase,
    duration: f64,
    encoder: &'a str,
    started: Instant,
}

/// Spawns ffmpeg, reports progress, honours cancellation. Keeps the stderr tail.
fn run_ffmpeg(ffmpeg: &Path, args: &[String], pass: Pass, cancel: &AtomicBool, emit: &mut dyn FnMut(Progress)) -> Result<Ran, Failure> {
    let Pass { phase, duration, encoder, started } = pass;
    let mut child = background(ffmpeg)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| Failure { error: format!("could not start ffmpeg: {e}"), log: String::new() })?;

    let stdout = child.stdout.take().expect("piped");
    let mut stderr = child.stderr.take().expect("piped");
    let (tx, rx) = mpsc::channel::<(String, String)>();
    let out_reader = std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some((k, v)) = line.split_once('=') {
                let _ = tx.send((k.trim().to_string(), v.trim().to_string()));
            }
        }
    });
    let err_reader = std::thread::spawn(move || {
        let mut tail: VecDeque<u8> = VecDeque::with_capacity(1 << 17);
        let mut buf = [0u8; 8192];
        while let Ok(n) = stderr.read(&mut buf) {
            if n == 0 {
                break;
            }
            tail.extend(&buf[..n]);
            while tail.len() > 1 << 17 {
                tail.pop_front();
            }
        }
        String::from_utf8_lossy(&tail.into_iter().collect::<Vec<_>>()).into_owned()
    });

    let (mut out_us, mut fps, mut speed) = (0f64, 0f64, 0f64);
    let mut last_emit = Instant::now() - Duration::from_secs(1);
    let phase_start = Instant::now();
    let status = loop {
        while let Ok((k, v)) = rx.try_recv() {
            match k.as_str() {
                "out_time_us" | "out_time_ms" => out_us = v.parse().unwrap_or(out_us),
                "fps" => fps = v.parse().unwrap_or(fps),
                "speed" => speed = v.trim_end_matches('x').parse().unwrap_or(speed),
                _ => {}
            }
        }
        if last_emit.elapsed() >= Duration::from_millis(250) {
            last_emit = Instant::now();
            let done = (out_us / 1e6).clamp(0.0, duration);
            let el = phase_start.elapsed().as_secs_f64();
            let rate = if speed > 0.0 { speed } else if el > 0.5 { done / el } else { 0.0 };
            emit(Progress {
                phase,
                progress: if duration > 0.0 { done / duration } else { 0.0 },
                fps,
                speed: rate,
                eta_sec: (rate > 0.0).then(|| (duration - done) / rate),
                elapsed_sec: started.elapsed().as_secs_f64(),
                encoder: encoder.into(),
            });
        }
        if cancel.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            let _ = out_reader.join();
            let _ = err_reader.join();
            return Err(Failure { error: "cancelled".into(), log: String::new() });
        }
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(e) => return Err(Failure { error: e.to_string(), log: String::new() }),
        }
    };
    let _ = out_reader.join();
    let stderr = err_reader.join().unwrap_or_default();
    if status.success() {
        Ok(Ran { stderr })
    } else {
        let last = stderr.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("ffmpeg failed").to_string();
        Err(Failure { error: last, log: stderr.lines().rev().take(40).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n") })
    }
}

fn graph_args(major: u32, path: &Path) -> Vec<String> {
    let p = path.to_string_lossy().into_owned();
    if major >= 7 { vec!["-/filter_complex".into(), p] } else { vec!["-filter_complex_script".into(), p] }
}

fn base_args(plan: &Plan, graph_file: &Path, major: u32, loglevel: &str) -> Vec<String> {
    let mut a: Vec<String> = ["-hide_banner", "-nostdin", "-y", "-loglevel", loglevel, "-progress", "pipe:1", "-nostats"].iter().map(|s| s.to_string()).collect();
    for i in &plan.inputs {
        a.extend(i.iter().cloned());
    }
    a.extend(graph_args(major, graph_file));
    a
}

pub fn run(req: Request, cancel: &AtomicBool, emit: &mut dyn FnMut(Progress)) -> Result<Done, Failure> {
    let fail = |e: String| Failure { error: e, log: String::new() };
    let started = Instant::now();
    let p = &req.project;
    let s = &req.settings;
    for f in compiler::required_files(p) {
        if !Path::new(&f).is_file() {
            return Err(fail(format!("media offline: {f}")));
        }
    }
    let output = PathBuf::from(&s.output);
    if let Some(dir) = output.parent() {
        std::fs::create_dir_all(dir).map_err(|e| fail(e.to_string()))?;
    }
    std::fs::create_dir_all(&req.work_dir).map_err(|e| fail(e.to_string()))?;
    let major = ffmpeg_major(&req.tools.ffmpeg);
    let text = req.ass.as_ref().map(|(a, f)| TextBurn { ass: a, fonts: f });

    // Pass 1: measure programme loudness.
    let mut measured_lufs = None;
    let loud = if s.loudnorm {
        let plan = compiler::compile(p, s, None, &Loudness::Analyze, &req.work_dir).map_err(fail)?;
        let gf = req.work_dir.join(format!("{}-loudness.graph", p.id));
        std::fs::write(&gf, &plan.graph).map_err(|e| fail(e.to_string()))?;
        let mut args = base_args(&plan, &gf, major, "info");
        args.extend(["-map", "[aout]", "-f", "null", "-"].iter().map(|s| s.to_string()));
        let ran = run_ffmpeg(&req.tools.ffmpeg, &args, Pass { phase: Phase::Loudness, duration: plan.duration, encoder: &req.encoder, started }, cancel, emit)?;
        match loudness::parse(&ran.stderr).map_err(fail)? {
            Some(m) => {
                measured_lufs = Some(m.input_i);
                Loudness::Apply(m)
            }
            None => Loudness::Off,
        }
    } else {
        Loudness::Off
    };

    // Pass 2: render.
    let plan = compiler::compile(p, s, text, &loud, &req.work_dir).map_err(fail)?;
    for m in &plan.masks {
        super::vignette::write_mask(&m.path, m.width, m.height, m.strength).map_err(fail)?;
    }
    let gf = req.work_dir.join(format!("{}-render.graph", p.id));
    std::fs::write(&gf, &plan.graph).map_err(|e| fail(e.to_string()))?;
    let tmp = partial_path(&output);
    let fps = p.settings.fps;

    let attempt = |encoder: &str, emit: &mut dyn FnMut(Progress)| {
        let mut args = base_args(&plan, &gf, major, "error");
        args.extend(compiler::output_args(s, &plan, encoder, fps.num, fps.den));
        args.push(tmp.to_string_lossy().into_owned());
        run_ffmpeg(&req.tools.ffmpeg, &args, Pass { phase: Phase::Render, duration: plan.duration, encoder, started }, cancel, emit)
    };

    let mut encoder = req.encoder.clone();
    let mut fell_back = false;
    let result = match attempt(&encoder, emit) {
        Err(f) if f.error != "cancelled" && is_hardware(&encoder) => {
            encoder = software_for(s.codec).to_string();
            fell_back = true;
            attempt(&encoder, emit)
        }
        r => r,
    };
    if let Err(f) = result {
        let _ = std::fs::remove_file(&tmp);
        return Err(f);
    }
    let _ = std::fs::remove_file(&output);
    std::fs::rename(&tmp, &output).map_err(|e| fail(format!("could not move the finished file into place: {e}")))?;
    let bytes = std::fs::metadata(&output).map(|m| m.len()).unwrap_or(0);
    Ok(Done { output: output.to_string_lossy().into_owned(), bytes, elapsed_sec: started.elapsed().as_secs_f64(), encoder, fell_back, measured_lufs })
}

#[cfg(test)]
mod tests {
    #[test]
    fn partial_name() {
        assert_eq!(super::partial_path(std::path::Path::new("/v/My Vlog.mp4")), std::path::PathBuf::from("/v/My Vlog.partial.mp4"));
    }
}
