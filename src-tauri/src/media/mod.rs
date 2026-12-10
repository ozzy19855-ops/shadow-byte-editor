pub mod cache;
pub mod jobs;
pub mod probe;
pub mod transcode;

use crate::model::{MediaAsset, MediaKind, ProxyStatus};
use crate::paths::AppPaths;
use crate::process::Tools;
use jobs::{Job, JobKind, JobQueue};
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeResult {
    pub path: String,
    pub media: Option<probe::Probed>,
    pub thumbnail_path: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetStatus {
    pub id: String,
    pub missing: bool,
    pub proxy_status: ProxyStatus,
    pub proxy_path: Option<String>,
    pub waveform_path: Option<String>,
    pub thumbnail_path: Option<String>,
}

/// Probes a batch of files with up to four ffprobe processes in flight.
pub fn probe_all(tools: Option<&Tools>, paths: &AppPaths, files: Vec<String>) -> Vec<ProbeResult> {
    let Some(tools) = tools else {
        return files.into_iter().map(|path| ProbeResult { path, media: None, thumbnail_path: None, error: Some("ffprobe was not found".into()) }).collect();
    };
    let mut results: Vec<Option<ProbeResult>> = vec![None; files.len()];
    for (chunk_idx, chunk) in files.chunks(4).enumerate() {
        std::thread::scope(|s| {
            let handles: Vec<_> = chunk.iter().map(|f| s.spawn(move || probe_one(tools, paths, f))).collect();
            for (i, h) in handles.into_iter().enumerate() {
                let r = h.join().unwrap_or_else(|_| ProbeResult { path: chunk[i].clone(), media: None, thumbnail_path: None, error: Some("probe crashed".into()) });
                results[chunk_idx * 4 + i] = Some(r);
            }
        });
    }
    results.into_iter().flatten().collect()
}

fn probe_one(tools: &Tools, paths: &AppPaths, file: &str) -> ProbeResult {
    let path = PathBuf::from(file);
    match probe::probe(&tools.ffprobe, &path) {
        Err(error) => ProbeResult { path: file.into(), media: None, thumbnail_path: None, error: Some(error) },
        Ok(media) => {
            let thumbnail_path = match media.kind {
                MediaKind::Image => Some(file.to_string()),
                MediaKind::Audio => None,
                MediaKind::Video => cache::key(&path).and_then(|k| {
                    let thumb = cache::files(paths, &k).thumb;
                    (thumb.exists() || transcode::thumbnail(&tools.ffmpeg, &path, &thumb, media.probe.duration_sec).is_ok()).then(|| thumb.to_string_lossy().into_owned())
                }),
            };
            ProbeResult { path: file.into(), media: Some(media), thumbnail_path, error: None }
        }
    }
}

fn has_audio(a: &MediaAsset) -> bool {
    a.kind == MediaKind::Audio || (a.kind == MediaKind::Video && a.probe.as_ref().is_some_and(|p| p.audio_codec.is_some()))
}

/// Reports cache state for each asset and queues whatever is missing.
/// `allow` registers the original file with the asset protocol scope.
pub fn register(assets: &[MediaAsset], paths: &AppPaths, queue: &JobQueue, allow: &dyn Fn(&Path)) -> Vec<AssetStatus> {
    assets
        .iter()
        .map(|a| {
            let src = PathBuf::from(&a.path);
            let key = cache::key(&src);
            let mut st = AssetStatus { id: a.id.clone(), missing: key.is_none(), proxy_status: ProxyStatus::None, proxy_path: None, waveform_path: None, thumbnail_path: a.thumbnail_path.clone() };
            let Some(key) = key else { return st };
            allow(&src);
            let files = cache::files(paths, &key);
            let duration = a.probe.as_ref().map(|p| p.duration_sec).unwrap_or(0.0);
            let job = |kind, output: &PathBuf| Job { asset_id: a.id.clone(), kind, input: src.clone(), output: output.clone(), duration_sec: duration };

            if a.probe.as_ref().is_some_and(|p| probe::needs_proxy(a.kind, &src, p)) {
                if files.proxy.exists() {
                    st.proxy_status = ProxyStatus::Ready;
                    st.proxy_path = Some(files.proxy.to_string_lossy().into_owned());
                } else {
                    queue.push(job(JobKind::Proxy, &files.proxy));
                    st.proxy_status = ProxyStatus::Pending;
                }
            }
            if has_audio(a) {
                if files.peaks.exists() {
                    st.waveform_path = Some(files.peaks.to_string_lossy().into_owned());
                } else {
                    queue.push(job(JobKind::Waveform, &files.peaks));
                }
            }
            if a.kind == MediaKind::Video {
                if files.thumb.exists() {
                    st.thumbnail_path = Some(files.thumb.to_string_lossy().into_owned());
                } else {
                    queue.push(job(JobKind::Thumbnail, &files.thumb));
                }
            }
            st
        })
        .collect()
}
