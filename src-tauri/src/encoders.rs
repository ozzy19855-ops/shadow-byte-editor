//! Hardware encoder discovery. A codec being compiled into ffmpeg says nothing
//! about the GPU in the machine, so every candidate is proven with a tiny
//! test encode before it is offered.

use crate::process::{hidden, locate_tool};
use serde::Serialize;
use std::path::Path;
use std::process::Stdio;
use std::thread;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Vendor {
    Nvidia,
    Intel,
    Amd,
    Software,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EncoderInfo {
    pub name: String,
    pub codec: &'static str,
    pub vendor: Vendor,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EncoderReport {
    pub ffmpeg_found: bool,
    pub ffmpeg_path: Option<String>,
    pub ffmpeg_version: Option<String>,
    /// Encoders that passed a live test encode, in preference order.
    pub available: Vec<EncoderInfo>,
    pub preferred_h264: String,
    pub preferred_hevc: String,
    /// Short label for the header badge, e.g. "NVENC".
    pub badge: String,
}

const CANDIDATES: &[(&str, &str, Vendor)] = &[
    ("h264_nvenc", "h264", Vendor::Nvidia),
    ("hevc_nvenc", "hevc", Vendor::Nvidia),
    ("h264_qsv", "h264", Vendor::Intel),
    ("hevc_qsv", "hevc", Vendor::Intel),
    ("h264_amf", "h264", Vendor::Amd),
    ("hevc_amf", "hevc", Vendor::Amd),
];

fn version(ffmpeg: &Path) -> Option<String> {
    let out = hidden(ffmpeg).args(["-hide_banner", "-version"]).output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    text.lines().next().and_then(|l| l.split_whitespace().nth(2)).map(str::to_owned)
}

fn compiled_encoders(ffmpeg: &Path) -> String {
    hidden(ffmpeg)
        .args(["-hide_banner", "-encoders"])
        .stderr(Stdio::null())
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default()
}

fn listed(encoders: &str, name: &str) -> bool {
    encoders.lines().any(|l| l.split_whitespace().nth(1) == Some(name))
}

fn test_encode(ffmpeg: &Path, encoder: &str) -> bool {
    hidden(ffmpeg)
        .args([
            "-hide_banner", "-nostdin", "-loglevel", "error",
            "-f", "lavfi", "-i", "color=c=black:s=256x144:r=30:d=0.2",
            "-frames:v", "3", "-c:v", encoder, "-f", "null", "-",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn badge(v: Vendor) -> &'static str {
    match v {
        Vendor::Nvidia => "NVENC",
        Vendor::Intel => "QSV",
        Vendor::Amd => "AMF",
        Vendor::Software => "CPU x264",
    }
}

/// Blocking: call from a worker thread only.
pub fn detect() -> EncoderReport {
    let Some(ffmpeg) = locate_tool("ffmpeg") else {
        return EncoderReport {
            ffmpeg_found: false,
            ffmpeg_path: None,
            ffmpeg_version: None,
            available: vec![],
            preferred_h264: "libx264".into(),
            preferred_hevc: "libx265".into(),
            badge: "NO FFMPEG".into(),
        };
    };

    let compiled = compiled_encoders(&ffmpeg);
    let probes: Vec<_> = CANDIDATES
        .iter()
        .filter(|(name, ..)| listed(&compiled, name))
        .map(|&(name, codec, vendor)| {
            let path = ffmpeg.clone();
            (name, codec, vendor, thread::spawn(move || test_encode(&path, name)))
        })
        .collect();

    let mut available: Vec<EncoderInfo> = probes
        .into_iter()
        .filter_map(|(name, codec, vendor, h)| h.join().unwrap_or(false).then(|| EncoderInfo { name: name.into(), codec, vendor }))
        .collect();

    for (name, codec) in [("libx264", "h264"), ("libx265", "hevc")] {
        if listed(&compiled, name) {
            available.push(EncoderInfo { name: name.into(), codec, vendor: Vendor::Software });
        }
    }

    let pick = |codec: &str, fallback: &str| {
        available.iter().find(|e| e.codec == codec).map(|e| e.name.clone()).unwrap_or_else(|| fallback.into())
    };
    let preferred_h264 = pick("h264", "libx264");
    let preferred_hevc = pick("hevc", "libx265");
    let top_vendor = available.first().map(|e| e.vendor).unwrap_or(Vendor::Software);

    EncoderReport {
        ffmpeg_found: true,
        ffmpeg_version: version(&ffmpeg),
        ffmpeg_path: Some(ffmpeg.to_string_lossy().into_owned()),
        available,
        preferred_h264,
        preferred_hevc,
        badge: badge(top_vendor).into(),
    }
}

#[cfg(test)]
mod tests {
    use super::listed;

    #[test]
    fn parses_encoder_table() {
        let table = " V....D h264_nvenc           NVIDIA NVENC H.264 encoder (codec h264)\n V....D libx264              libx264 H.264 / AVC";
        assert!(listed(table, "h264_nvenc"));
        assert!(listed(table, "libx264"));
        assert!(!listed(table, "h264_amf"));
    }
}
