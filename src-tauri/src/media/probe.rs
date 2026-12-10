//! ffprobe wrapper and media classification.

use crate::model::{MediaKind, MediaProbe, Rational};
use crate::process::hidden;
use serde::Serialize;
use serde_json::Value;
use std::path::Path;
use std::process::Stdio;

pub const IMAGE_EXT: &[&str] = &["png", "jpg", "jpeg", "webp", "bmp"];
pub const VIDEO_EXT: &[&str] = &["mp4", "mkv", "mov", "webm", "m4v", "avi"];
pub const AUDIO_EXT: &[&str] = &["mp3", "wav", "m4a", "aac", "flac", "ogg", "opus"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Probed {
    pub path: String,
    pub name: String,
    pub kind: MediaKind,
    pub probe: MediaProbe,
}

pub fn extension(path: &Path) -> String {
    path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_ascii_lowercase()
}

fn parse_rate(s: &str) -> Option<Rational> {
    let (n, d) = s.split_once('/')?;
    let (num, den) = (n.parse::<u32>().ok()?, d.parse::<u32>().ok()?);
    (num > 0 && den > 0).then_some(Rational { num, den })
}

fn num<T: std::str::FromStr>(v: &Value) -> Option<T> {
    match v {
        Value::String(s) => s.parse().ok(),
        Value::Number(n) => n.to_string().parse().ok(),
        _ => None,
    }
}

fn rotation(stream: &Value) -> i64 {
    if let Some(r) = stream["tags"]["rotate"].as_str().and_then(|s| s.parse::<i64>().ok()) {
        return r;
    }
    stream["side_data_list"]
        .as_array()
        .into_iter()
        .flatten()
        .find_map(|sd| sd["rotation"].as_i64().or_else(|| sd["rotation"].as_f64().map(|f| f as i64)))
        .unwrap_or(0)
}

/// Interprets ffprobe's JSON. Split out from `probe` so it can be unit-tested.
pub fn interpret(path: &Path, json: &Value) -> Result<(MediaKind, MediaProbe), String> {
    let streams = json["streams"].as_array().cloned().unwrap_or_default();
    let is_cover = |s: &Value| s["disposition"]["attached_pic"].as_i64() == Some(1);
    let video = streams.iter().find(|s| s["codec_type"] == "video" && !is_cover(s));
    let audio = streams.iter().find(|s| s["codec_type"] == "audio");
    let ext = extension(path);

    let kind = if IMAGE_EXT.contains(&ext.as_str()) && video.is_some() {
        MediaKind::Image
    } else if video.is_some() {
        MediaKind::Video
    } else if audio.is_some() {
        MediaKind::Audio
    } else {
        return Err("no playable video or audio stream".into());
    };

    let duration = num::<f64>(&json["format"]["duration"])
        .or_else(|| video.and_then(|v| num::<f64>(&v["duration"])))
        .or_else(|| audio.and_then(|a| num::<f64>(&a["duration"])))
        .unwrap_or(0.0);
    if kind != MediaKind::Image && duration <= 0.0 {
        return Err("could not determine duration".into());
    }

    let mut probe = MediaProbe { duration_sec: if kind == MediaKind::Image { 0.0 } else { duration }, bit_rate: num(&json["format"]["bit_rate"]), ..Default::default() };
    if let Some(v) = video {
        let (mut w, mut h) = (v["width"].as_u64().map(|x| x as u32), v["height"].as_u64().map(|x| x as u32));
        if rotation(v).rem_euclid(180) == 90 {
            std::mem::swap(&mut w, &mut h);
        }
        probe.width = w;
        probe.height = h;
        probe.video_codec = v["codec_name"].as_str().map(str::to_owned);
        if kind == MediaKind::Video {
            probe.fps = v["avg_frame_rate"].as_str().and_then(parse_rate).or_else(|| v["r_frame_rate"].as_str().and_then(parse_rate));
        }
    }
    if let Some(a) = audio {
        probe.audio_codec = a["codec_name"].as_str().map(str::to_owned);
        probe.sample_rate = num(&a["sample_rate"]);
        probe.channels = a["channels"].as_u64().map(|c| c as u32);
    }
    Ok((kind, probe))
}

pub fn probe(ffprobe: &Path, path: &Path) -> Result<Probed, String> {
    if !path.is_file() {
        return Err("file not found".into());
    }
    let out = hidden(ffprobe)
        .args(["-v", "error", "-print_format", "json", "-show_format", "-show_streams"])
        .arg(path)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("could not run ffprobe: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(err.lines().last().unwrap_or("ffprobe failed").to_string());
    }
    let json: Value = serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())?;
    let (kind, probe) = interpret(path, &json)?;
    Ok(Probed {
        path: path.to_string_lossy().into_owned(),
        name: path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        kind,
        probe,
    })
}

/// WebView2 decodes H.264/VP8/VP9/AV1 in MP4/WebM reliably; anything else, or
/// anything heavy enough to stutter while scrubbing, gets an intra-frame proxy.
pub fn needs_proxy(kind: MediaKind, path: &Path, p: &MediaProbe) -> bool {
    if kind != MediaKind::Video {
        return false;
    }
    let ext = extension(path);
    let codec = p.video_codec.as_deref().unwrap_or("");
    let web_codec = matches!(codec, "h264" | "vp8" | "vp9" | "av1");
    let web_container = matches!(ext.as_str(), "mp4" | "m4v" | "webm") || (ext == "mov" && codec == "h264");
    let large = p.width.unwrap_or(0) > 1280 || p.height.unwrap_or(0) > 720;
    let heavy = p.bit_rate.unwrap_or(0) > 25_000_000;
    let high_fps = p.fps.map(|r| r.as_f64() > 61.0).unwrap_or(false);
    !web_codec || !web_container || large || heavy || high_fps
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn classifies_phone_footage() {
        let j = json!({
            "format": {"duration": "12.5", "bit_rate": "40000000"},
            "streams": [
                {"codec_type": "video", "codec_name": "hevc", "width": 3840, "height": 2160, "avg_frame_rate": "60000/1001",
                 "side_data_list": [{"rotation": -90}]},
                {"codec_type": "audio", "codec_name": "aac", "sample_rate": "48000", "channels": 2}
            ]
        });
        let (kind, p) = interpret(Path::new("C:/a.MOV"), &j).unwrap();
        assert_eq!(kind, MediaKind::Video);
        assert_eq!((p.width, p.height), (Some(2160), Some(3840)));
        assert_eq!(p.fps, Some(Rational { num: 60000, den: 1001 }));
        assert_eq!(p.sample_rate, Some(48000));
        assert!(needs_proxy(kind, Path::new("a.mov"), &p));
    }

    #[test]
    fn mp3_with_cover_art_is_audio() {
        let j = json!({
            "format": {"duration": "3.0"},
            "streams": [
                {"codec_type": "audio", "codec_name": "mp3", "sample_rate": "44100", "channels": 2},
                {"codec_type": "video", "codec_name": "mjpeg", "disposition": {"attached_pic": 1}}
            ]
        });
        assert_eq!(interpret(Path::new("x.mp3"), &j).unwrap().0, MediaKind::Audio);
    }

    #[test]
    fn small_h264_mp4_plays_directly() {
        let p = MediaProbe { duration_sec: 1.0, width: Some(1280), height: Some(720), video_codec: Some("h264".into()), fps: Some(Rational { num: 30, den: 1 }), ..Default::default() };
        assert!(!needs_proxy(MediaKind::Video, Path::new("a.mp4"), &p));
        assert!(needs_proxy(MediaKind::Video, Path::new("a.mkv"), &p));
    }
}
