//! Translates a project into one deterministic ffmpeg invocation.
//!
//! Each media clip gets its own input with accurate input seeking
//! (`-ss`/`-t` before `-i`), so only the used range is decoded. Video clips
//! are contain-fitted, transformed and overlaid bottom track first onto a
//! black canvas at the export's compose size; text from the .ass script is
//! burned in at that size, then the frame is padded to the output size if
//! the aspect differs. Audio from every audible clip is retimed, faded,
//! delayed to its timeline position and mixed over a silent bed that fixes
//! the programme length, then loudness-normalized.

use super::{Codec, ExportSettings};
use super::transitions;
use crate::model::{Clip, ClipEffects, Crop, MediaClip, MediaKind, Project, Track, TrackKind, TransitionKind};
use crate::text::filter_path;
use std::fmt::Write;
use std::path::Path;

#[derive(Debug, Clone, PartialEq)]
pub struct Measured {
    pub input_i: f64,
    pub input_tp: f64,
    pub input_lra: f64,
    pub input_thresh: f64,
    pub target_offset: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Loudness {
    Off,
    /// First pass: audio graph only, ending in a measuring loudnorm.
    Analyze,
    /// Second pass: linear normalization from measured values.
    Apply(Measured),
}

#[derive(Debug, Clone)]
pub struct Plan {
    /// Per-input argument groups, each ending in `-i <path>`.
    pub inputs: Vec<Vec<String>>,
    pub graph: String,
    pub duration: f64,
    pub has_video: bool,
    /// Vignette masks the runner must write before ffmpeg starts.
    pub masks: Vec<Mask>,
}

pub struct TextBurn<'a> {
    pub ass: &'a Path,
    pub fonts: &'a Path,
}

fn n(v: f64) -> String {
    let s = format!("{v:.6}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s.is_empty() || s == "-0" { "0".into() } else { s.into() }
}

fn even(v: f64) -> u32 {
    ((v / 2.0).round() as u32 * 2).max(2)
}

/// Splits a speed factor into atempo stages within its 0.5–2.0 range.
fn atempo_chain(speed: f64) -> Vec<String> {
    let mut out = Vec::new();
    let mut s = speed;
    while s > 2.0 {
        out.push("atempo=2".to_string());
        s /= 2.0;
    }
    while s < 0.5 {
        out.push("atempo=0.5".to_string());
        s /= 0.5;
    }
    if (s - 1.0).abs() > 1e-6 {
        out.push(format!("atempo={}", n(s)));
    }
    out
}

/// Compose size: the project's aspect fitted inside the output frame.
pub fn compose_size(project: &Project, s: &ExportSettings) -> (u32, u32) {
    let pa = project.settings.width as f64 / project.settings.height as f64;
    let (ow, oh) = (s.width as f64, s.height as f64);
    if ow / oh > pa { (even(oh * pa), s.height) } else { (s.width, even(ow / pa)) }
}

fn audible_fn(project: &Project) -> impl Fn(&Track) -> bool {
    let any_solo = project.tracks.iter().any(|t| t.solo);
    move |t: &Track| if any_solo { t.solo } else { !t.muted }
}

pub fn programme_frames(project: &Project) -> i64 {
    project.clips.values().map(Clip::end).max().unwrap_or(0)
}

/// Files that must exist for the export to run.
pub fn required_files(project: &Project) -> Vec<String> {
    let mut v: Vec<String> = project
        .clips
        .values()
        .filter_map(|c| match c {
            Clip::Media(m) => project.assets.get(&m.asset_id).map(|a| a.path.clone()),
            _ => None,
        })
        .collect();
    v.sort();
    v.dedup();
    v
}

#[derive(Debug, Clone, PartialEq)]
pub struct Mask {
    pub path: std::path::PathBuf,
    pub width: u32,
    pub height: u32,
    pub strength: f64,
}

fn dip_color(kind: TransitionKind) -> &'static str {
    if kind == TransitionKind::DipWhite { "white" } else { "black" }
}

/// RGB-domain grade matching the CSS filters the preview uses.
fn grade_filters(e: &ClipEffects) -> Vec<String> {
    let mut f = vec!["format=rgb24".to_string()];
    if e.exposure.abs() > 1e-4 {
        let k = n(2f64.powf(e.exposure));
        f.push(format!("colorchannelmixer=rr={k}:gg={k}:bb={k}"));
    }
    if (e.contrast - 1.0).abs() > 1e-4 {
        let c = n(e.contrast);
        let ch = format!("clip((val-127.5)*{c}+127.5,0,255)");
        f.push(format!("lutrgb=r='{ch}':g='{ch}':b='{ch}'"));
    }
    if (e.saturation - 1.0).abs() > 1e-4 {
        let s = e.saturation;
        let m = [
            [0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s],
            [0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s],
            [0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s],
        ];
        f.push(format!(
            "colorchannelmixer=rr={}:rg={}:rb={}:gr={}:gg={}:gb={}:br={}:bg={}:bb={}",
            n(m[0][0]), n(m[0][1]), n(m[0][2]), n(m[1][0]), n(m[1][1]), n(m[1][2]), n(m[2][0]), n(m[2][1]), n(m[2][2])
        ));
    }
    f
}

pub fn compile(project: &Project, s: &ExportSettings, text: Option<TextBurn>, loud: &Loudness, work_dir: &Path) -> Result<Plan, String> {
    let fps_r = project.settings.fps;
    let fps = fps_r.as_f64();
    let rate = format!("{}/{}", fps_r.num, fps_r.den);
    let frames = programme_frames(project);
    if frames <= 0 {
        return Err("the timeline is empty".into());
    }
    let dur = frames as f64 / fps;
    let (cw, ch) = compose_size(project, s);
    let audible = audible_fn(project);
    let secs = |f: i64| n(f as f64 / fps);

    // Clips in compositing order: video tracks bottom-up (earlier clips first), then audio tracks.
    let mut ordered: Vec<(&Track, &MediaClip)> = Vec::new();
    let video: Vec<&Track> = project.tracks.iter().filter(|t| t.kind == TrackKind::Video).rev().collect();
    let audio: Vec<&Track> = project.tracks.iter().filter(|t| t.kind == TrackKind::Audio).collect();
    for t in video.iter().chain(audio.iter()) {
        if !audible(t) {
            continue;
        }
        let mut clips: Vec<&MediaClip> = project
            .clips
            .values()
            .filter_map(|c| match c {
                Clip::Media(m) if m.track_id == t.id => Some(m),
                _ => None,
            })
            .collect();
        clips.sort_by_key(|c| (c.start, c.id.clone()));
        ordered.extend(clips.into_iter().map(|c| (*t, c)));
    }

    let mut inputs: Vec<Vec<String>> = Vec::new();
    let mut masks: Vec<Mask> = Vec::new();
    let mut g = String::new();
    let analyze = matches!(loud, Loudness::Analyze);
    let mut overlays: Vec<String> = Vec::new();
    let mut audio_labels: Vec<String> = Vec::new();

    for (track, clip) in &ordered {
        let Some(asset) = project.assets.get(&clip.asset_id) else { continue };
        let (from, to) = transitions::render_window(project, clip);
        let win = to - from;
        let win_s = secs(win);
        let rel = |f: i64| n((f - from) as f64 / fps);
        let cut_in = transitions::cut_into(project, clip);
        let cut_out = transitions::cut_out(project, clip);
        let wants_video = track.kind == TrackKind::Video && asset.kind != MediaKind::Audio && !analyze;
        let has_audio = clip.audio_muted != Some(true)
            && (asset.kind == MediaKind::Audio || (asset.kind == MediaKind::Video && asset.probe.as_ref().is_some_and(|p| p.audio_codec.is_some())));
        if !wants_video && !has_audio {
            continue;
        }

        // Source range for the whole window; frames before the source start are held.
        let src_start_f = clip.source_in as f64 - (clip.start - from) as f64 * clip.speed;
        let missing_pre = if src_start_f < 0.0 { -src_start_f / clip.speed } else { 0.0 };
        let idx = inputs.len();
        if asset.kind == MediaKind::Image {
            inputs.push(vec!["-loop".into(), "1".into(), "-framerate".into(), rate.clone(), "-t".into(), win_s.clone(), "-i".into(), asset.path.clone()]);
        } else {
            inputs.push(vec!["-ss".into(), n(src_start_f.max(0.0) / fps), "-t".into(), n(win as f64 * clip.speed / fps), "-i".into(), asset.path.clone()]);
        }

        if wants_video {
            let fx = clip.effects.unwrap_or(ClipEffects { exposure: 0.0, contrast: 1.0, saturation: 1.0, vignette: 0.0, crop: Crop { left: 0.0, top: 0.0, right: 0.0, bottom: 0.0 } });
            let p = asset.probe.as_ref();
            let cr = fx.crop;
            let (aw, ah) = (
                p.and_then(|p| p.width).unwrap_or(16) as f64 * (1.0 - cr.left - cr.right).max(0.01),
                p.and_then(|p| p.height).unwrap_or(9) as f64 * (1.0 - cr.top - cr.bottom).max(0.01),
            );
            let (mut fw, mut fh) = (cw as f64, cw as f64 * ah / aw);
            if fh > ch as f64 {
                fh = ch as f64;
                fw = ch as f64 * aw / ah;
            }
            let t = clip.transform;
            let (w, h) = (even(fw * t.scale), even(fh * t.scale));
            let label = format!("v{idx}");

            let mut pre = vec![if (clip.speed - 1.0).abs() > 1e-6 { format!("setpts=(PTS-STARTPTS)/{}", n(clip.speed)) } else { "setpts=PTS-STARTPTS".into() }, format!("fps={rate}")];
            if missing_pre > 0.0 {
                pre.push(format!("tpad=start_mode=clone:start_duration={}", n(missing_pre / fps)));
            }
            pre.push(format!("tpad=stop_mode=clone:stop_duration={win_s}"));
            pre.push(format!("trim=duration={win_s}"));
            if fx.has_crop() {
                pre.push(format!("crop=iw*{}:ih*{}:iw*{}:ih*{}", n(1.0 - cr.left - cr.right), n(1.0 - cr.top - cr.bottom), n(cr.left), n(cr.top)));
            }
            pre.push(format!("scale={w}:{h}:flags=lanczos"));
            if fx.has_color() || fx.vignette > 1e-4 {
                pre.extend(grade_filters(&fx));
            }

            let mut post = vec!["format=yuva420p".to_string()];
            if let Some(c) = cut_in {
                match c.kind {
                    TransitionKind::Crossfade => post.push(format!("fade=t=in:st={}:d={}:alpha=1", rel(clip.start - c.pre), secs(c.duration))),
                    k => post.push(format!("fade=t=in:st={}:d={}:color={}", rel(clip.start), secs(c.post), dip_color(k))),
                }
            }
            if let Some((_, c)) = cut_out {
                if c.kind != TransitionKind::Crossfade {
                    post.push(format!("fade=t=out:st={}:d={}:color={}", rel(clip.start + clip.duration - c.pre), secs(c.pre), dip_color(c.kind)));
                }
            }
            if t.opacity < 0.999 {
                post.push(format!("colorchannelmixer=aa={}", n(t.opacity.clamp(0.0, 1.0))));
            }
            if t.rotation.abs() > 0.01 {
                let a = n(t.rotation.to_radians());
                post.push(format!("rotate={a}:c=none:ow=rotw({a}):oh=roth({a})"));
            }
            post.push(format!("setpts=PTS+{}/TB", secs(from)));

            if fx.vignette > 1e-4 {
                let midx = idx + 1;
                let path = work_dir.join(format!("vignette-{w}x{h}-{}.png", (fx.vignette * 1000.0).round() as i64));
                inputs.push(vec!["-loop".into(), "1".into(), "-framerate".into(), rate.clone(), "-t".into(), win_s.clone(), "-i".into(), path.to_string_lossy().into_owned()]);
                if !masks.iter().any(|m| m.path == path) {
                    masks.push(Mask { path, width: w, height: h, strength: fx.vignette });
                }
                let _ = writeln!(g, "[{midx}:v:0]format=rgba,setpts=PTS-STARTPTS[m{idx}];");
                let _ = writeln!(g, "[{idx}:v:0]{}[{label}g];", pre.join(","));
                let _ = writeln!(g, "[{label}g][m{idx}]overlay=0:0:format=rgb:shortest=1,{}[{label}];", post.join(","));
            } else {
                let _ = writeln!(g, "[{idx}:v:0]{},{}[{label}];", pre.join(","), post.join(","));
            }
            overlays.push(format!(
                "[{label}]overlay=x='{}-overlay_w/2':y='{}-overlay_h/2':eof_action=pass:enable='gte(t,{})*lt(t,{})'",
                n(t.x * cw as f64),
                n(t.y * ch as f64),
                secs(from),
                secs(to)
            ));
        }

        if has_audio {
            let gain = clip.volume_db + if track.kind == TrackKind::Audio { track.gain_db } else { 0.0 };
            let label = format!("a{idx}");
            let mut chain = vec!["asetpts=PTS-STARTPTS".to_string()];
            chain.extend(atempo_chain(clip.speed));
            chain.push("aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo".into());
            if missing_pre > 0.0 {
                chain.push(format!("adelay=delays={}:all=1", (missing_pre / fps * 1000.0).round() as i64));
            }
            chain.push(format!("apad=whole_dur={win_s}"));
            chain.push(format!("atrim=duration={win_s}"));
            if gain.abs() > 0.001 {
                chain.push(format!("volume={}dB", n(gain)));
            }
            if clip.fade_in > 0 {
                chain.push(format!("afade=t=in:st={}:d={}", rel(clip.start), secs(clip.fade_in)));
            }
            if clip.fade_out > 0 {
                chain.push(format!("afade=t=out:st={}:d={}", rel(clip.start + clip.duration - clip.fade_out), secs(clip.fade_out)));
            }
            if let Some(c) = cut_in {
                match c.kind {
                    TransitionKind::Crossfade => chain.push(format!("afade=t=in:st={}:d={}", rel(clip.start - c.pre), secs(c.duration))),
                    _ => chain.push(format!("afade=t=in:st={}:d={}", rel(clip.start), secs(c.post))),
                }
            }
            if let Some((next, c)) = cut_out {
                match c.kind {
                    TransitionKind::Crossfade => chain.push(format!("afade=t=out:st={}:d={}", rel(next.start - c.pre), secs(c.duration))),
                    _ => chain.push(format!("afade=t=out:st={}:d={}", rel(clip.start + clip.duration - c.pre), secs(c.pre))),
                }
            }
            let ms = (from as f64 / fps * 1000.0).round() as i64;
            if ms > 0 {
                chain.push(format!("adelay=delays={ms}:all=1"));
            }
            let _ = writeln!(g, "[{idx}:a:0]{}[{label}];", chain.join(","));
            audio_labels.push(label);
        }
    }

    let has_video = !analyze;
    if has_video {
        let _ = writeln!(g, "color=c=black:s={cw}x{ch}:r={rate}:d={},format=yuva420p[base0];", n(dur));
        let mut cur = "base0".to_string();
        for (i, ov) in overlays.iter().enumerate() {
            let next = format!("base{}", i + 1);
            let _ = writeln!(g, "[{cur}]{ov}[{next}];");
            cur = next;
        }
        let mut tail = vec!["format=yuv420p".to_string()];
        if let Some(t) = &text {
            tail.push(format!("ass=filename={}:fontsdir={}", filter_path(t.ass), filter_path(t.fonts)));
        }
        if (cw, ch) != (s.width, s.height) {
            tail.push(format!("pad={}:{}:(ow-iw)/2:(oh-ih)/2:black", s.width, s.height));
        }
        tail.push(format!("trim=duration={}", n(dur)));
        let _ = writeln!(g, "[{cur}]{}[vout];", tail.join(","));
    }

    let _ = writeln!(g, "anullsrc=r=48000:cl=stereo,atrim=duration={}[sil];", n(dur));
    let mix_in: String = std::iter::once("[sil]".to_string()).chain(audio_labels.iter().map(|l| format!("[{l}]"))).collect();
    let _ = writeln!(g, "{mix_in}amix=inputs={}:duration=first:dropout_transition=0:normalize=0[mix];", audio_labels.len() + 1);
    let lufs = n(s.target_lufs);
    match loud {
        Loudness::Off => g.push_str("[mix]anull[aout]"),
        Loudness::Analyze => {
            let _ = write!(g, "[mix]loudnorm=I={lufs}:TP=-1:LRA=11:print_format=json[aout]");
        }
        Loudness::Apply(m) => {
            let lra = m.input_lra.clamp(11.0, 50.0);
            let _ = write!(
                g,
                "[mix]loudnorm=I={lufs}:TP=-1:LRA={}:measured_I={}:measured_TP={}:measured_LRA={}:measured_thresh={}:offset={}:linear=true:print_format=summary,aresample=48000[aout]",
                n(lra),
                n(m.input_i),
                n(m.input_tp),
                n(m.input_lra),
                n(m.input_thresh),
                n(m.target_offset)
            );
        }
    }

    Ok(Plan { inputs, graph: g, duration: dur, has_video, masks })
}

/// Encoder flags tuned for YouTube uploads.
pub fn encoder_args(encoder: &str, codec: Codec, kbps: u32, fps: f64) -> Vec<String> {
    let b = format!("{kbps}k");
    let max = format!("{}k", kbps * 3 / 2);
    let buf = format!("{}k", kbps * 2);
    let gop = ((fps * 2.0).round() as u32).max(1).to_string();
    let mut a: Vec<String> = vec!["-c:v".into(), encoder.into()];
    let push = |a: &mut Vec<String>, xs: &[&str]| a.extend(xs.iter().map(|s| s.to_string()));
    match encoder {
        e if e.ends_with("_nvenc") => {
            push(&mut a, &["-preset", "p5", "-tune", "hq", "-rc", "vbr", "-cq", if codec == Codec::Hevc { "21" } else { "19" }, "-spatial-aq", "1", "-pix_fmt", "yuv420p"]);
        }
        e if e.ends_with("_qsv") => push(&mut a, &["-preset", "slow", "-look_ahead", "1", "-pix_fmt", "nv12"]),
        e if e.ends_with("_amf") => push(&mut a, &["-quality", "quality", "-rc", "vbr_peak", "-pix_fmt", "yuv420p"]),
        "libx265" => push(&mut a, &["-preset", "fast", "-crf", "20", "-pix_fmt", "yuv420p", "-x265-params", "log-level=error"]),
        _ => push(&mut a, &["-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p"]),
    }
    if !(encoder == "libx264" || encoder == "libx265") {
        push(&mut a, &["-b:v", &b]);
    }
    push(&mut a, &["-maxrate", &max, "-bufsize", &buf, "-g", &gop]);
    match codec {
        Codec::H264 => push(&mut a, &["-profile:v", "high"]),
        Codec::Hevc => push(&mut a, &["-tag:v", "hvc1"]),
    }
    a
}

/// Output flags: AAC audio, fast start, and no metadata beyond the streams themselves.
pub fn output_args(s: &ExportSettings, plan: &Plan, encoder: &str, fps_num: u32, fps_den: u32) -> Vec<String> {
    let mut a: Vec<String> = vec!["-map".into(), "[vout]".into(), "-map".into(), "[aout]".into()];
    a.extend(encoder_args(encoder, s.codec, s.video_bitrate_kbps, fps_num as f64 / fps_den as f64));
    for x in [
        "-r",
        &format!("{fps_num}/{fps_den}"),
        "-c:a",
        "aac",
        "-b:a",
        &format!("{}k", s.audio_bitrate_kbps),
        "-ar",
        "48000",
        "-t",
        &n(plan.duration),
        "-movflags",
        "+faststart",
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
        "-fflags",
        "+bitexact",
        "-flags:a",
        "+bitexact",
        "-metadata:s:v:0",
        "handler_name=VideoHandler",
        "-metadata:s:a:0",
        "handler_name=SoundHandler",
        "-metadata:s:v:0",
        "encoder= ",
        "-metadata:s:a:0",
        "encoder= ",
        "-f",
        "mp4",
    ] {
        a.push(x.to_string());
    }
    a
}

#[cfg(test)]
mod tests {
    use super::*;

    const PROJECT: &str = include_str!("../../tests/fixtures/project.sbeproj");

    fn settings() -> ExportSettings {
        ExportSettings { width: 1920, height: 1080, codec: Codec::H264, encoder: None, video_bitrate_kbps: 24000, audio_bitrate_kbps: 320, loudnorm: true, target_lufs: -14.0, output: "out.mp4".into() }
    }

    #[test]
    fn compiles_fixture_project() {
        let p: Project = serde_json::from_str(PROJECT).unwrap();
        let plan = compile(&p, &settings(), None, &Loudness::Off, Path::new("/w")).unwrap();
        assert_eq!(plan.inputs.len(), 3, "video clip + vignette mask + music clip");
        assert!((plan.duration - 900.0 / 60.0).abs() < 1e-9);
        assert!(plan.graph.contains("overlay=x='960-overlay_w/2'"));
        assert!(plan.graph.contains("[sil][a2]amix=inputs=2"), "muted video audio is left out: {}", plan.graph);
        assert!(plan.graph.contains("crop=iw*0.85:ih*0.98:iw*0.1:ih*0"));
        assert!(plan.graph.contains("colorchannelmixer=rr=1.414214:gg=1.414214:bb=1.414214"));
        assert!(plan.graph.contains("lutrgb=r='clip((val-127.5)*1.2+127.5"));
        assert!(plan.graph.contains("fade=t=in:st=0:d=0.5:color=black"), "no neighbour: dip fades in over the full 30 frames");
        assert_eq!(plan.masks.len(), 1);
        assert!(plan.graph.contains("volume=-12dB"));
        assert!(plan.graph.contains("afade=t=out:st=14:d=1"));
        assert!(plan.graph.trim_end().ends_with("[aout]"));
        assert!(!plan.graph.contains("loudnorm"));
    }

    #[test]
    fn analyze_pass_has_no_video() {
        let p: Project = serde_json::from_str(PROJECT).unwrap();
        let plan = compile(&p, &settings(), None, &Loudness::Analyze, Path::new("/w")).unwrap();
        assert!(!plan.graph.contains("[vout]"));
        assert!(plan.graph.contains("print_format=json"));
    }

    #[test]
    fn vertical_output_pads_a_landscape_project() {
        let p: Project = serde_json::from_str(PROJECT).unwrap();
        let s = ExportSettings { width: 1080, height: 1920, ..settings() };
        assert_eq!(compose_size(&p, &s), (1080, 608));
        let plan = compile(&p, &s, None, &Loudness::Off, Path::new("/w")).unwrap();
        assert!(plan.graph.contains("pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black"));
    }

    #[test]
    fn atempo_stays_in_range() {
        assert_eq!(atempo_chain(4.0), vec!["atempo=2", "atempo=2"]);
        assert_eq!(atempo_chain(0.25), vec!["atempo=0.5", "atempo=0.5"]);
        assert_eq!(atempo_chain(1.5), vec!["atempo=1.5"]);
        assert!(atempo_chain(1.0).is_empty());
    }

    #[test]
    fn gpu_encoders_get_vbr_bitrates() {
        let a = encoder_args("h264_nvenc", Codec::H264, 24000, 60.0).join(" ");
        assert!(a.contains("-b:v 24000k") && a.contains("-maxrate 36000k") && a.contains("-g 120"));
        let x = encoder_args("libx264", Codec::H264, 24000, 60.0).join(" ");
        assert!(x.contains("-preset veryfast") && !x.contains("-b:v"));
    }
}
