//! Renders a real project through both export passes and inspects the file.

use sbe_lib::export::{runner, Codec, ExportSettings};
use sbe_lib::model::Project;
use sbe_lib::process::Tools;
use serde_json::json;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;

fn sh(tools: &Tools, args: &[&str]) {
    assert!(Command::new(&tools.ffmpeg).args(["-hide_banner", "-loglevel", "error", "-y"]).args(args).status().unwrap().success(), "{args:?}");
}

fn media(dir: &Path, tools: &Tools) -> (PathBuf, PathBuf, PathBuf) {
    let v = dir.join("clip.mp4");
    let m = dir.join("music.wav");
    let i = dir.join("logo.png");
    sh(tools, &["-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=4", "-f", "lavfi", "-i", "sine=f=440:d=4,volume=-24dB", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", v.to_str().unwrap()]);
    sh(tools, &["-f", "lavfi", "-i", "sine=f=220:d=6,volume=-18dB", m.to_str().unwrap()]);
    sh(tools, &["-f", "lavfi", "-i", "color=c=0xDC2626:s=400x400", "-frames:v", "1", i.to_str().unwrap()]);
    (v, m, i)
}

fn project(v: &Path, m: &Path, i: &Path) -> Project {
    let tf = |x: f64, y: f64, s: f64, r: f64, o: f64| json!({"x": x, "y": y, "scale": s, "rotation": r, "opacity": o});
    let track = |id: &str, kind: &str, name: &str| json!({"id": id, "kind": kind, "name": name, "muted": false, "solo": false, "locked": false, "gainDb": 0});
    let mclip = |id: &str, trk: &str, asset: &str, start: i64, dur: i64, src: i64, speed: f64, t: serde_json::Value| json!({
        "type": "media", "id": id, "trackId": trk, "assetId": asset, "name": id, "start": start, "duration": dur,
        "sourceIn": src, "speed": speed, "volumeDb": 0, "fadeIn": 0, "fadeOut": 0, "transform": t});
    let mut music = mclip("c_mus", "A1", "a_mus", 0, 180, 0, 1.0, tf(0.5, 0.5, 1.0, 0.0, 1.0));
    music["volumeDb"] = json!(-6);
    music["fadeIn"] = json!(30);
    music["fadeOut"] = json!(30);
    let p = json!({
        "version": 1, "id": "prj_e2e", "title": "E2E", "createdAt": "2026-01-01T00:00:00Z", "updatedAt": "2026-01-01T00:00:00Z",
        "settings": {"width": 1920, "height": 1080, "fps": {"num": 30, "den": 1}, "sampleRate": 48000, "aspect": "16:9"},
        "tracks": [track("V3", "video", "V3"), track("V2", "video", "V2"), track("V1", "video", "V1"), track("A1", "audio", "A1"), track("A2", "audio", "A2"), track("A3", "audio", "A3")],
        "clips": {
            "c_v1": mclip("c_v1", "V1", "a_vid", 0, 105, 15, 1.0, tf(0.5, 0.5, 1.0, 0.0, 1.0)),
            "c_v2": mclip("c_v2", "V1", "a_vid", 105, 60, 0, 2.0, tf(0.5, 0.5, 1.0, 0.0, 1.0)),
            "c_logo": mclip("c_logo", "V2", "a_logo", 30, 120, 0, 1.0, tf(0.85, 0.2, 0.25, 10.0, 0.8)),
            "c_mus": music,
            "c_txt": {"type": "text", "id": "c_txt", "trackId": "V3", "name": "t", "start": 0, "duration": 180, "text": "EXPORT",
                "style": {"fontFamily": "Inter", "fontWeight": 800, "fontSize": 160, "fill": "#FAFAFA", "strokeEnabled": false, "stroke": "#000000",
                          "strokeWidth": 0, "backgroundEnabled": false, "background": "#000000", "align": "center", "letterSpacing": 0},
                "preset": "popOvershoot", "animIn": 6, "animOut": 4, "transform": tf(0.5, 0.5, 1.0, 0.0, 1.0), "keyframes": []}
        },
        "assets": {
            "a_vid": {"id": "a_vid", "kind": "video", "name": "clip.mp4", "path": v, "proxyStatus": "none", "probe": {"durationSec": 4.0, "width": 1280, "height": 720, "audioCodec": "aac"}},
            "a_mus": {"id": "a_mus", "kind": "audio", "name": "music.wav", "path": m, "proxyStatus": "none", "probe": {"durationSec": 6.0}},
            "a_logo": {"id": "a_logo", "kind": "image", "name": "logo.png", "path": i, "proxyStatus": "none", "probe": {"durationSec": 0, "width": 400, "height": 400}}
        },
        "markers": []
    });
    serde_json::from_value(p).unwrap()
}

fn probe(tools: &Tools, file: &Path) -> serde_json::Value {
    let out = Command::new(&tools.ffprobe).args(["-v", "error", "-print_format", "json", "-show_format", "-show_streams"]).arg(file).output().unwrap();
    serde_json::from_slice(&out.stdout).unwrap()
}

fn integrated_lufs(tools: &Tools, file: &Path) -> f64 {
    let out = Command::new(&tools.ffmpeg).args(["-hide_banner", "-nostats", "-i"]).arg(file).args(["-af", "ebur128=framelog=quiet", "-f", "null", "-"]).output().unwrap();
    let log = String::from_utf8_lossy(&out.stderr);
    let summary = &log[log.rfind("Summary:").expect("ebur128 summary")..];
    let line = summary.lines().find(|l| l.trim_start().starts_with("I:")).unwrap();
    line.split_whitespace().nth(1).unwrap().parse().unwrap()
}

fn pixel(tools: &Tools, file: &Path, t: f64, x: u32, y: u32) -> [u8; 3] {
    let out = Command::new(&tools.ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-ss", &t.to_string(), "-i"])
        .arg(file)
        .args(["-frames:v", "1", "-vf", &format!("format=rgb24,crop=2:2:{x}:{y}"), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"])
        .output()
        .unwrap();
    [out.stdout[0], out.stdout[1], out.stdout[2]]
}

/// Pixel from the n-th decoded frame (exact, unlike -ss which rounds to the next frame).
fn frame_pixel(tools: &Tools, file: &Path, n: u32, x: u32, y: u32) -> [u8; 3] {
    let out = Command::new(&tools.ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-i"])
        .arg(file)
        .args(["-vf", &format!("select=eq(n\\,{n}),format=rgb24,crop=2:2:{x}:{y}"), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"])
        .output()
        .unwrap();
    [out.stdout[0], out.stdout[1], out.stdout[2]]
}

#[test]
fn renders_project_with_loudnorm_and_text() {
    let Some(tools) = Tools::find() else { return };
    let dir = std::env::temp_dir().join(format!("sbe-export-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let (v, m, i) = media(&dir, &tools);
    let p = project(&v, &m, &i);
    let ass = dir.join("t.ass");
    std::fs::write(&ass, sbe_lib::text::ass::compile(&p, &Default::default())).unwrap();
    let out = dir.join("out dir").join("Final Cut.mp4");
    let settings = ExportSettings { width: 1920, height: 1080, codec: Codec::H264, encoder: None, video_bitrate_kbps: 12000, audio_bitrate_kbps: 320, loudnorm: true, target_lufs: -14.0, output: out.to_string_lossy().into() };
    let req = runner::Request { tools: tools.clone(), project: p, settings, encoder: "libx264".into(), ass: Some((ass, sbe_lib::text::fonts_dir(None))), work_dir: dir.join("work") };
    let mut phases = Vec::new();
    let done = runner::run(req, &AtomicBool::new(false), &mut |pr| phases.push((pr.phase, pr.progress))).unwrap_or_else(|f| panic!("{}\n{}", f.error, f.log));

    assert!(out.exists() && !dir.join("out dir").join("Final Cut.partial.mp4").exists());
    assert!(done.measured_lufs.unwrap() < -20.0, "source was quiet: {:?}", done.measured_lufs);
    assert!(phases.iter().any(|(p, _)| *p == runner::Phase::Loudness));
    assert!(phases.iter().any(|(p, _)| *p == runner::Phase::Render));

    let info = probe(&tools, &out);
    let streams = info["streams"].as_array().unwrap();
    let v = streams.iter().find(|s| s["codec_type"] == "video").unwrap();
    let a = streams.iter().find(|s| s["codec_type"] == "audio").unwrap();
    assert_eq!((v["width"].as_u64(), v["height"].as_u64(), v["codec_name"].as_str()), (Some(1920), Some(1080), Some("h264")));
    assert_eq!(v["r_frame_rate"], "30/1");
    assert_eq!((a["codec_name"].as_str(), a["sample_rate"].as_str()), (Some("aac"), Some("48000")));
    let dur: f64 = info["format"]["duration"].as_str().unwrap().parse().unwrap();
    assert!((dur - 6.0).abs() < 0.08, "duration {dur}");
    let tags = info["format"]["tags"].as_object().cloned().unwrap_or_default();
    assert!(!tags.contains_key("encoder") && !tags.contains_key("comment") && !tags.contains_key("title"), "format tags leaked: {tags:?}");
    for s in streams {
        let t = s["tags"].as_object().cloned().unwrap_or_default();
        let enc = t.get("encoder").and_then(|v| v.as_str()).unwrap_or("");
        assert!(enc.trim().is_empty(), "stream encoder tag leaked: {t:?}");
    }

    let lufs = integrated_lufs(&tools, &out);
    assert!((lufs + 14.0).abs() <= 1.0, "integrated loudness {lufs} LUFS");

    // Burned-in text at the centre, logo top-right, testsrc behind both.
    let centre = pixel(&tools, &out, 2.0, 960, 540);
    assert!(centre.iter().all(|c| *c > 200), "text pixel {centre:?}");
    let logo = pixel(&tools, &out, 2.0, 1632, 216);
    assert!(logo[0] > 150 && logo[1] < 110, "logo pixel {logo:?}");
    let after_logo = pixel(&tools, &out, 5.5, 1632, 216);
    assert!(!(after_logo[0] > 150 && after_logo[1] < 60 && after_logo[2] < 60), "logo should be gone at 5.5s: {after_logo:?}");

    if let Ok(keep) = std::env::var("EXPORT_OUT") {
        std::fs::copy(&out, keep).unwrap();
    }
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn cancel_stops_and_cleans_up() {
    let Some(tools) = Tools::find() else { return };
    let dir = std::env::temp_dir().join(format!("sbe-cancel-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let (v, m, i) = media(&dir, &tools);
    let mut p = project(&v, &m, &i);
    // Stretch the still to a long programme so there is time to cancel.
    if let Some(sbe_lib::model::Clip::Media(c)) = p.clips.get_mut("c_logo") {
        c.duration = 30 * 600;
    }
    let out = dir.join("cancel.mp4");
    let settings = ExportSettings { width: 3840, height: 2160, codec: Codec::H264, encoder: Some("libx264".into()), video_bitrate_kbps: 40000, audio_bitrate_kbps: 192, loudnorm: false, target_lufs: -14.0, output: out.to_string_lossy().into() };
    let req = runner::Request { tools, project: p, settings, encoder: "libx264".into(), ass: None, work_dir: dir.join("work") };
    let cancel = AtomicBool::new(false);
    let mut seen = 0;
    let r = runner::run(req, &cancel, &mut |pr| {
        if pr.progress > 0.0 || pr.elapsed_sec > 2.0 {
            seen += 1;
            cancel.store(true, std::sync::atomic::Ordering::SeqCst);
        }
    });
    assert_eq!(r.unwrap_err().error, "cancelled");
    assert!(seen > 0);
    assert!(!out.exists() && !dir.join("cancel.partial.mp4").exists());
    std::fs::remove_dir_all(dir).ok();
}

fn still(tools: &Tools, dir: &Path, name: &str, color: &str) -> PathBuf {
    let p = dir.join(format!("{name}.png"));
    sh(tools, &["-f", "lavfi", "-i", &format!("color=c={color}:s=320x180"), "-frames:v", "1", p.to_str().unwrap()]);
    p
}

/// Reference grade, identical to `gradePixel` in src/engine/effects.ts.
fn grade(exposure: f64, contrast: f64, sat: f64, rgb: [f64; 3]) -> [f64; 3] {
    let k = 2f64.powf(exposure);
    let c: Vec<f64> = rgb.iter().map(|v| ((v * k).min(255.0) - 127.5) * contrast + 127.5).map(|v| v.clamp(0.0, 255.0)).collect();
    let m = [
        [0.213 + 0.787 * sat, 0.715 - 0.715 * sat, 0.072 - 0.072 * sat],
        [0.213 - 0.213 * sat, 0.715 + 0.285 * sat, 0.072 - 0.072 * sat],
        [0.213 - 0.213 * sat, 0.715 - 0.715 * sat, 0.072 + 0.928 * sat],
    ];
    let mut out = [0.0; 3];
    for i in 0..3 {
        out[i] = (m[i][0] * c[0] + m[i][1] * c[1] + m[i][2] * c[2]).clamp(0.0, 255.0);
    }
    out
}

#[test]
fn transitions_grade_and_vignette_render() {
    let Some(tools) = Tools::find() else { return };
    let dir = std::env::temp_dir().join(format!("sbe-fx-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let (red, blue, green, gray, white) = (still(&tools, &dir, "r", "0xFF0000"), still(&tools, &dir, "b", "0x0000FF"), still(&tools, &dir, "g", "0x00FF00"), still(&tools, &dir, "y", "0x806040"), still(&tools, &dir, "w", "0xFFFFFF"));
    let tf = |x: f64, y: f64, s: f64| json!({"x": x, "y": y, "scale": s, "rotation": 0, "opacity": 1});
    let track = |id: &str, kind: &str| json!({"id": id, "kind": kind, "name": id, "muted": false, "solo": false, "locked": false, "gainDb": 0});
    let clip = |id: &str, trk: &str, asset: &str, start: i64, dur: i64, t: serde_json::Value| json!({
        "type": "media", "id": id, "trackId": trk, "assetId": asset, "name": id, "start": start, "duration": dur,
        "sourceIn": 0, "speed": 1, "volumeDb": 0, "fadeIn": 0, "fadeOut": 0, "transform": t});
    let asset = |id: &str, p: &PathBuf| json!({"id": id, "kind": "image", "name": id, "path": p, "proxyStatus": "none", "probe": {"durationSec": 0, "width": 320, "height": 180}});
    let mut b = clip("b", "V1", "ab", 60, 60, tf(0.5, 0.5, 1.0));
    b["transitionIn"] = json!({"kind": "crossfade", "duration": 20});
    let mut g = clip("g", "V1", "ag", 120, 60, tf(0.5, 0.5, 1.0));
    g["transitionIn"] = json!({"kind": "dipBlack", "duration": 30});
    let mut y = clip("y", "V2", "ay", 0, 180, tf(0.2, 0.25, 0.3));
    y["effects"] = json!({"exposure": 0.5, "contrast": 1.2, "saturation": 1.5, "vignette": 0, "crop": {"left": 0, "top": 0, "right": 0, "bottom": 0}});
    let mut w = clip("w", "V3", "aw", 0, 180, tf(0.8, 0.75, 0.4));
    w["effects"] = json!({"exposure": 0, "contrast": 1, "saturation": 1, "vignette": 0.8, "crop": {"left": 0.25, "top": 0, "right": 0, "bottom": 0}});
    let p: Project = serde_json::from_value(json!({
        "version": 1, "id": "prj_fx", "title": "FX", "createdAt": "x", "updatedAt": "x",
        "settings": {"width": 1280, "height": 720, "fps": {"num": 30, "den": 1}, "sampleRate": 48000, "aspect": "16:9"},
        "tracks": [track("V3", "video"), track("V2", "video"), track("V1", "video"), track("A1", "audio")],
        "clips": {"r": clip("r", "V1", "ar", 0, 60, tf(0.5, 0.5, 1.0)), "b": b, "g": g, "y": y, "w": w},
        "assets": {"ar": asset("ar", &red), "ab": asset("ab", &blue), "ag": asset("ag", &green), "ay": asset("ay", &gray), "aw": asset("aw", &white)},
        "markers": []
    }))
    .unwrap();
    let out = dir.join("fx.mp4");
    let settings = ExportSettings { width: 1280, height: 720, codec: Codec::H264, encoder: None, video_bitrate_kbps: 20000, audio_bitrate_kbps: 192, loudnorm: false, target_lufs: -14.0, output: out.to_string_lossy().into() };
    let req = runner::Request { tools: tools.clone(), project: p, settings, encoder: "libx264".into(), ass: None, work_dir: dir.join("work") };
    runner::run(req, &AtomicBool::new(false), &mut |_| ()).unwrap_or_else(|f| panic!("{}\n{}", f.error, f.log));

    if let Ok(keep) = std::env::var("FX_OUT") {
        std::fs::copy(&out, keep).unwrap();
    }
    let at = |f: f64, x: u32, y: u32| frame_pixel(&tools, &out, f as u32, x, y);
    let near = |a: [u8; 3], b: [f64; 3], tol: f64, what: &str| {
        for i in 0..3 {
            assert!((a[i] as f64 - b[i]).abs() <= tol, "{what}: got {a:?}, want {b:?}");
        }
    };
    // Crossfade red → blue: alpha = (60 - 50) / 20 = 0.5 at the cut.
    near(at(60.0, 640, 600), [127.5, 0.0, 127.5], 14.0, "crossfade midpoint");
    near(at(45.0, 640, 600), [255.0, 0.0, 0.0], 14.0, "before crossfade");
    // Dip to black blue → green: A at f=112 is (112-105)/15 dark; B black at the cut, clean 15 frames later.
    near(at(112.0, 640, 600), [0.0, 0.0, 255.0 * (1.0 - 7.0 / 15.0)], 14.0, "dip out of blue");
    near(at(120.0, 640, 600), [0.0, 0.0, 0.0], 14.0, "dip at cut");
    near(at(140.0, 640, 600), [0.0, 255.0, 0.0], 14.0, "after dip");
    // Grade on the brown still matches the CSS-filter reference.
    near(at(30.0, 256, 180), grade(0.5, 1.2, 1.5, [128.0, 96.0, 64.0]), 10.0, "grade");
    // Vignette: centre of the white still stays white, its corner darkens toward 20%.
    let c = at(30.0, 1024, 540);
    assert!(c.iter().all(|v| *v > 235), "vignette centre {c:?}");
    let corner = at(30.0, 1024 - 128 + 4, 540 - 144 + 4);
    assert!(corner.iter().all(|v| *v < 120), "vignette corner {corner:?}");
    std::fs::remove_dir_all(dir).ok();
}
