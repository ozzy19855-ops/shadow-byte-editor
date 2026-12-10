//! Compiles a project's text layers into an Advanced SubStation script for
//! ffmpeg's libass filter. Every frame of every text clip is evaluated with
//! the same curves as the preview, turned into a draw list, and runs of
//! identical frames merge into a single event. Animated stretches therefore
//! become one event per frame, holds become one event.

use super::anim::{cursor_glyph, evaluate, plan_words, preset, transform_at, AnimClip, SPEC};
use super::fonts::{face_for, Face};
use crate::model::{Project, TextAlign, TextClip, TrackKind};
use serde::Deserialize;
use std::collections::HashMap;
use std::fmt::Write;

/// Layout widths measured by the frontend at `style.fontSize`, scale 1, no
/// tracking. Only used for shapes that wrap text (background pill).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextMetrics {
    #[serde(default)]
    pub lines: Vec<f64>,
    #[serde(default)]
    pub chunks: Vec<f64>,
}

pub type MetricsMap = HashMap<String, TextMetrics>;

const LAYERS_PER_TRACK: i64 = 16;

fn num(v: f64) -> String {
    let s = format!("{:.2}", if v.abs() < 0.005 { 0.0 } else { v });
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s.is_empty() || s == "-0" { "0".into() } else { s.into() }
}

/// "#RRGGBB" → "&HBBGGRR&".
fn colour(hex: &str) -> String {
    let h = hex.trim_start_matches('#');
    let (r, g, b) = if h.len() >= 6 { (&h[0..2], &h[2..4], &h[4..6]) } else { ("FF", "FF", "FF") };
    format!("&H{}{}{}&", b.to_uppercase(), g.to_uppercase(), r.to_uppercase())
}

fn alpha(a: f64) -> String {
    format!("&H{:02X}&", ((1.0 - a.clamp(0.0, 1.0)) * 255.0).round() as u8)
}

/// Escapes text so it can never open an override block, and pins spaces so
/// libass keeps them for layout the way the canvas does.
fn escape(s: &str) -> String {
    s.replace('\\', "\u{29F5}").replace('{', "\u{FF5B}").replace('}', "\u{FF5D}").replace(' ', "\\h")
}

pub fn timestamp(sec: f64) -> String {
    let cs = (sec.max(0.0) * 100.0).round() as i64;
    format!("{}:{:02}:{:02}.{:02}", cs / 360_000, (cs / 6000) % 60, (cs / 100) % 60, cs % 100)
}

fn rect_path(x: f64, y: f64, w: f64, h: f64) -> String {
    format!("m {} {} l {} {} {} {} {} {}", num(x), num(y), num(x + w), num(y), num(x + w), num(y + h), num(x), num(y + h))
}

fn round_rect_path(x: f64, y: f64, w: f64, h: f64, r: f64) -> String {
    let r = r.min(w / 2.0).min(h / 2.0);
    let c = r * 0.447_715; // 1 - kappa(0.5523)
    let (x1, y1, x2, y2) = (x + w, y + h, x, y);
    format!(
        "m {} {} l {} {} b {} {} {} {} {} {} l {} {} b {} {} {} {} {} {} l {} {} b {} {} {} {} {} {} l {} {} b {} {} {} {} {} {}",
        num(x2 + r), num(y2),
        num(x1 - r), num(y2),
        num(x1 - c), num(y2), num(x1), num(y2 + c), num(x1), num(y2 + r),
        num(x1), num(y1 - r),
        num(x1), num(y1 - c), num(x1 - c), num(y1), num(x1 - r), num(y1),
        num(x2 + r), num(y1),
        num(x2 + c), num(y1), num(x2), num(y1 - c), num(x2), num(y1 - r),
        num(x2), num(y2 + r),
        num(x2), num(y2 + c), num(x2 + c), num(y2), num(x2 + r), num(y2),
    )
}

struct Line {
    text: String,
    size: f64,
    cy: f64,
    lh: f64,
    color: String,
}

fn layout(clip: &TextClip, size: f64, ay: f64) -> Vec<Line> {
    let p = preset(clip.preset);
    let c = &SPEC.constants;
    let lh = size * c.line_height;
    let fill = clip.style.fill.clone();
    if p.words {
        return vec![Line { text: String::new(), size, cy: ay, lh, color: fill }];
    }
    let raw: Vec<&str> = clip.text.split('\n').collect();
    if p.lower_third {
        let sub = size * c.lower_third.sub_scale;
        let sub_lh = sub * c.line_height;
        let total = lh + (raw.len() as f64 - 1.0) * sub_lh;
        let top = ay - total / 2.0;
        return raw
            .iter()
            .enumerate()
            .map(|(i, t)| {
                if i == 0 {
                    Line { text: (*t).into(), size, cy: top + lh / 2.0, lh, color: fill.clone() }
                } else {
                    Line { text: (*t).into(), size: sub, cy: top + lh + sub_lh * (i as f64 - 0.5), lh: sub_lh, color: c.lower_third.sub_color.clone() }
                }
            })
            .collect();
    }
    let top = ay - lh * raw.len() as f64 / 2.0;
    raw.iter().enumerate().map(|(i, t)| Line { text: (*t).into(), size, cy: top + lh * (i as f64 + 0.5), lh, color: fill.clone() }).collect()
}

/// One frame of one clip as (layer offset, event text) pairs.
fn frame_items(clip: &TextClip, metrics: Option<&TextMetrics>, local: i64, fps: f64, w: f64, h: f64) -> Vec<(i64, String)> {
    let s = &clip.style;
    let p = preset(clip.preset);
    let c = &SPEC.constants;
    let face: Face = face_for(&s.font_family, s.font_weight);
    let tf = transform_at(clip.transform, &clip.keyframes, local);
    let st = evaluate(&AnimClip { preset: clip.preset, text: &clip.text, duration: clip.duration, anim_in: clip.anim_in, anim_out: clip.anim_out }, local, fps);
    let a = (tf.opacity * st.opacity).clamp(0.0, 1.0);
    if a <= 0.0 {
        return vec![];
    }
    let em = s.font_size * tf.scale;
    let size = em * st.scale;
    let ax = tf.x * w + st.jx * em;
    let ay = tf.y * h + st.jy * em;
    let tracking = s.letter_spacing + st.tracking;
    let align = if p.lower_third { TextAlign::Left } else { s.align };
    let an = match align {
        TextAlign::Left => 4,
        TextAlign::Center => 5,
        TextAlign::Right => 6,
    };
    let rot = -(tf.rotation + st.rotation);
    let lines = layout(clip, size, ay);
    let stroke = if s.stroke_enabled { s.stroke_width * tf.scale * st.scale } else { 0.0 };
    let geo = |extra: &str| format!("\\org({},{})\\frz{}{}", num(ax), num(ay), num(rot), extra);
    let font = |sz: f64| format!("\\fn{}\\b{}\\fs{}\\fsp{}", face.ass_name, if face.ass_bold { 1 } else { 0 }, num(face.ass_size(sz)), num(tracking * sz));
    let mut items = Vec::new();

    let block_top = lines[0].cy - lines[0].lh / 2.0;
    let block_bottom = lines[lines.len() - 1].cy + lines[lines.len() - 1].lh / 2.0;

    if s.background_enabled && !p.lower_third {
        let base_w = if p.words {
            metrics.and_then(|m| m.chunks.get(st.chunk.max(0) as usize).copied())
        } else {
            metrics.map(|m| {
                m.lines
                    .iter()
                    .zip(&lines)
                    .map(|(lw, l)| lw * size / s.font_size + tracking * size * l.text.chars().count() as f64)
                    .fold(0.0, f64::max)
            })
        };
        if let Some(bw) = base_w {
            let bw = if p.words { bw * size / s.font_size } else { bw };
            let x0 = match align {
                TextAlign::Left => ax,
                TextAlign::Right => ax - bw,
                TextAlign::Center => ax - bw / 2.0,
            };
            let (px, py) = (size * c.pill.pad_x, size * c.pill.pad_y);
            items.push((
                0,
                format!(
                    "{{\\an7\\pos(0,0){}\\p1\\bord0\\shad0\\1c{}\\alpha{}}}{}",
                    geo(""),
                    colour(&s.background),
                    alpha(a),
                    round_rect_path(x0 - px, block_top - py, bw + px * 2.0, block_bottom - block_top + py * 2.0, size * c.pill.radius)
                ),
            ));
        }
    }

    let mut clip_rect = String::new();
    if p.lower_third {
        let bw = (c.lower_third.bar_width * size).max(1.0);
        let bx = ax - c.lower_third.bar_gap * size;
        let bh = (block_bottom - block_top) * st.bar;
        if bh > 0.0 {
            items.push((1, format!("{{\\an7\\pos(0,0){}\\p1\\bord0\\shad0\\1c{}\\alpha{}}}{}", geo(""), colour("#DC2626"), alpha(a), rect_path(bx, (block_top + block_bottom) / 2.0 - bh / 2.0, bw, bh))));
        }
        clip_rect = format!("\\clip({},0,{},{})", num(bx + bw), num(w), num(h));
    }

    let cursor = cursor_glyph(&face.family);
    let mut remaining = st.visible_chars;
    let mut cursor_line: Option<usize> = None;
    let n_lines = lines.len();

    for (i, l) in lines.iter().enumerate() {
        let mut x = ax;
        let mut cy = l.cy;
        let mut mask = clip_rect.clone();
        if p.mask {
            mask = format!("\\clip(0,{},{},{})", num(l.cy - l.lh / 2.0), num(w), num(l.cy + l.lh / 2.0));
            cy += st.slide * l.lh;
        }
        if p.lower_third {
            x -= (1.0 - st.reveal) * c.lower_third.slide * size;
        }

        let base = |col: &str, al: f64, bord: f64| format!("\\an{an}\\pos({},{}){}{}\\bord{}\\shad0\\1c{}\\3c{}\\alpha{}", num(x), num(cy), geo(&mask), font(l.size), num(bord), colour(col), colour(&s.stroke), alpha(al));

        let body = if p.words {
            let plan = plan_words(&clip.text, clip.duration);
            let hl = s.highlight.clone().unwrap_or_else(|| "#FACC15".into());
            let mut out = String::new();
            let mut first = true;
            for (j, word) in plan.words.iter().enumerate() {
                if plan.chunk_of[j] as i64 != st.chunk {
                    continue;
                }
                if !first {
                    out.push_str("\\h");
                }
                first = false;
                if j as i64 == st.active_word {
                    let _ = write!(out, "{{{}\\1c{}}}{}{{{}\\1c{}}}", font(l.size * c.words.active_scale), colour(&hl), escape(word), font(l.size), colour(&l.color));
                } else {
                    out.push_str(&escape(word));
                }
            }
            out
        } else if p.cursor {
            let chars: Vec<char> = l.text.chars().collect();
            let mut vis = chars.len();
            if cursor_line.is_none() && (remaining < chars.len() || i == n_lines - 1) {
                vis = remaining.min(chars.len());
                cursor_line = Some(i);
            } else if cursor_line.is_some() {
                vis = 0;
            }
            remaining = remaining.saturating_sub(chars.len());
            let visible: String = chars[..vis].iter().collect();
            let hidden: String = chars[vis..].iter().collect();
            let show_cursor = cursor_line == Some(i) && st.cursor_on;
            format!(
                "{}{{\\alpha{}}}{}{{\\alpha&HFF&}}{}",
                escape(&visible),
                if show_cursor { alpha(a) } else { "&HFF&".into() },
                cursor,
                escape(&hidden)
            )
        } else {
            escape(&l.text)
        };

        if st.rgb > 0.0 && !p.words {
            let off = st.rgb * size;
            let ghost = |dx: f64, col: &str| {
                format!(
                    "{{\\an{an}\\pos({},{}){}{}\\bord0\\shad0\\1c{}\\alpha{}}}{}",
                    num(x + dx),
                    num(cy),
                    geo(&mask),
                    font(l.size),
                    colour(col),
                    alpha(a * c.rgb_alpha),
                    body.replace(&format!("\\alpha{}", alpha(a)), &format!("\\alpha{}", alpha(a * c.rgb_alpha)))
                )
            };
            items.push((2, ghost(-off, &c.rgb_colors[0])));
            items.push((2, ghost(off, &c.rgb_colors[1])));
        }
        items.push((3, format!("{{{}}}{}", base(&l.color, a, stroke), body)));
    }
    items
}

/// Compiles every visible text clip into a complete .ass script.
pub fn compile(project: &Project, metrics: &MetricsMap) -> String {
    let w = project.settings.width as f64;
    let h = project.settings.height as f64;
    let fps = project.settings.fps.as_f64();
    let mut out = String::new();
    let _ = write!(
        out,
        "[Script Info]\nScriptType: v4.00+\nPlayResX: {}\nPlayResY: {}\nLayoutResX: {}\nLayoutResY: {}\nWrapStyle: 2\nScaledBorderAndShadow: yes\nKerning: yes\nYCbCr Matrix: None\n\n",
        project.settings.width, project.settings.height, project.settings.width, project.settings.height
    );
    out.push_str("[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n");
    out.push_str("Style: Default,Inter,48,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1\n\n");
    out.push_str("[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n");

    let video: Vec<_> = project.tracks.iter().filter(|t| t.kind == TrackKind::Video).collect();
    let any_solo = video.iter().any(|t| t.solo);
    for (idx, track) in video.iter().enumerate() {
        if if any_solo { !track.solo } else { track.muted } {
            continue;
        }
        let layer_base = (video.len() - 1 - idx) as i64 * LAYERS_PER_TRACK;
        let mut clips: Vec<&TextClip> = project
            .clips
            .values()
            .filter_map(|c| match c {
                crate::model::Clip::Text(t) if t.track_id == track.id => Some(t),
                _ => None,
            })
            .collect();
        clips.sort_by_key(|c| c.start);
        for clip in clips {
            let m = metrics.get(&clip.id);
            let mut run_start = 0i64;
            let mut prev: Option<Vec<(i64, String)>> = None;
            let flush = |out: &mut String, items: &[(i64, String)], f0: i64, f1: i64| {
                let t0 = timestamp(((clip.start + f0) as f64 - 0.5) / fps);
                let t1 = timestamp(((clip.start + f1) as f64 + 0.5) / fps);
                for (layer, text) in items {
                    let _ = writeln!(out, "Dialogue: {},{},{},Default,{},0,0,0,,{}", layer_base + layer, t0, t1, clip.id, text);
                }
            };
            for f in 0..clip.duration {
                let items = frame_items(clip, m, f, fps, w, h);
                match &prev {
                    Some(p) if *p == items => {}
                    _ => {
                        if let Some(p) = prev.take() {
                            flush(&mut out, &p, run_start, f - 1);
                        }
                        run_start = f;
                        prev = Some(items);
                    }
                }
            }
            if let Some(p) = prev {
                flush(&mut out, &p, run_start, clip.duration - 1);
            }
        }
    }
    out
}
