//! End-to-end check of probe → register → proxy/waveform/thumbnail jobs
//! against a real ffmpeg. Skipped when ffmpeg is not installed.

use sbe_lib::media::jobs::{JobEvent, JobKind, JobQueue, JobState};
use sbe_lib::media::{self, probe};
use sbe_lib::model::{MediaAsset, MediaKind, ProxyStatus};
use sbe_lib::paths::AppPaths;
use sbe_lib::process::Tools;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

fn make_clip(dir: &std::path::Path, tools: &Tools) -> PathBuf {
    let out = dir.join("uhd.mkv");
    let ok = Command::new(&tools.ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=1920x1080:r=60:d=2", "-f", "lavfi", "-i", "sine=f=440:d=2"])
        .args(["-c:v", "libx265", "-preset", "ultrafast", "-x265-params", "log-level=error", "-c:a", "aac", "-shortest"])
        .arg(&out)
        .status()
        .unwrap()
        .success();
    assert!(ok, "fixture encode failed");
    out
}

#[test]
fn import_pipeline_with_real_ffmpeg() {
    let Some(tools) = Tools::find() else {
        eprintln!("ffmpeg not found, skipping");
        return;
    };
    let dir = std::env::temp_dir().join(format!("sbe-media-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let paths = AppPaths::under(dir.join("appdata"));
    paths.ensure().unwrap();
    let clip = make_clip(&dir, &tools);

    let probed = media::probe_all(Some(&tools), &paths, vec![clip.to_string_lossy().into(), dir.join("nope.mp4").to_string_lossy().into()]);
    assert_eq!(probed.len(), 2);
    assert!(probed[1].error.is_some());
    let m = probed[0].media.clone().expect("probe ok");
    assert_eq!(m.kind, MediaKind::Video);
    assert_eq!((m.probe.width, m.probe.height), (Some(1920), Some(1080)));
    assert!((m.probe.duration_sec - 2.0).abs() < 0.1);
    assert!(probed[0].thumbnail_path.as_deref().map(|p| std::path::Path::new(p).exists()).unwrap_or(false));

    let events: Arc<Mutex<Vec<JobEvent>>> = Arc::default();
    let sink = events.clone();
    let queue = JobQueue::new(Some(tools.clone()), Arc::new(move |e| sink.lock().unwrap().push(e)));
    let asset = MediaAsset {
        id: "ast_t".into(),
        kind: m.kind,
        name: m.name.clone(),
        path: m.path.clone(),
        probe: Some(m.probe.clone()),
        proxy_status: ProxyStatus::None,
        proxy_path: None,
        waveform_path: None,
        thumbnail_path: probed[0].thumbnail_path.clone(),
        license: None,
    };
    let status = media::register(std::slice::from_ref(&asset), &paths, &queue, &|_| {});
    assert_eq!(status[0].proxy_status, ProxyStatus::Pending);
    assert!(!status[0].missing);
    // Registering again while running must not double-queue.
    media::register(std::slice::from_ref(&asset), &paths, &queue, &|_| {});

    let deadline = Instant::now() + Duration::from_secs(120);
    let done = |kind| events.lock().unwrap().iter().any(|e| e.job == kind && matches!(e.state, JobState::Done));
    while !(done(JobKind::Proxy) && done(JobKind::Waveform)) {
        assert!(Instant::now() < deadline, "jobs timed out: {:?}", events.lock().unwrap());
        assert!(!events.lock().unwrap().iter().any(|e| matches!(e.state, JobState::Failed)), "job failed: {:?}", events.lock().unwrap());
        std::thread::sleep(Duration::from_millis(100));
    }
    let proxy_runs = events.lock().unwrap().iter().filter(|e| e.job == JobKind::Proxy && matches!(e.state, JobState::Queued)).count();
    assert_eq!(proxy_runs, 1);

    let after = media::register(&[asset], &paths, &queue, &|_| {});
    assert_eq!(after[0].proxy_status, ProxyStatus::Ready);
    let proxy = PathBuf::from(after[0].proxy_path.clone().unwrap());
    let pp = probe::probe(&tools.ffprobe, &proxy).unwrap();
    assert_eq!((pp.probe.width, pp.probe.height), (Some(640), Some(360)));
    assert_eq!(pp.probe.video_codec.as_deref(), Some("h264"));
    assert!(pp.probe.audio_codec.is_some());

    let peaks = std::fs::read(after[0].waveform_path.clone().unwrap()).unwrap();
    assert!((195..=205).contains(&peaks.len()), "peaks: {}", peaks.len());
    // lavfi sine defaults to 1/8 amplitude, so peaks sit near 255 / 8.
    let max = peaks.iter().copied().max().unwrap();
    assert!((28..=36).contains(&max), "peak max {max}");

    queue.shutdown();
    std::fs::remove_dir_all(dir).ok();
}
