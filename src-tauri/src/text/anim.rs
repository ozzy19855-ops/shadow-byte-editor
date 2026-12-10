//! Port of `src/text/anim.ts`. Keep the arithmetic in the same order: the
//! cross-language fixture test compares the two to 1e-9.

use crate::model::{Easing, KeyframeProperty, TextKeyframe, TextPresetId, Transform};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::LazyLock;

const SPEC_JSON: &str = include_str!("../../../src/text/presets.json");

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Prop {
    Opacity,
    Scale,
    Dx,
    Dy,
    Rotation,
    Tracking,
    Slide,
    Typed,
    Rgb,
    Bar,
    Reveal,
    Shake,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Track {
    pub prop: Prop,
    pub keys: Vec<(f64, f64)>,
    pub ease: Easing,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Post {
    pub frames: i64,
    pub tracks: Vec<Track>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PresetSpec {
    #[serde(rename = "in")]
    pub intro: Vec<Track>,
    pub out: Vec<Track>,
    pub post: Option<Post>,
    #[serde(default)]
    pub rest: HashMap<Prop, f64>,
    #[serde(default)]
    pub mask: bool,
    #[serde(default)]
    pub cursor: bool,
    #[serde(default)]
    pub words: bool,
    #[serde(default, rename = "lowerThird")]
    pub lower_third: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pill {
    pub pad_x: f64,
    pub pad_y: f64,
    pub radius: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Words {
    pub max_words: usize,
    pub max_chars: usize,
    pub active_scale: f64,
    pub pop_sec: f64,
    pub pop_from: f64,
    pub pop_ease: Easing,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LowerThird {
    pub sub_scale: f64,
    pub sub_color: String,
    pub bar_width: f64,
    pub bar_gap: f64,
    pub slide: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Constants {
    pub line_height: f64,
    pub cursor_blink_sec: f64,
    pub rgb_alpha: f64,
    pub rgb_colors: [String; 2],
    pub pill: Pill,
    pub words: Words,
    pub lower_third: LowerThird,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Spec {
    pub constants: Constants,
    pub presets: HashMap<TextPresetId, PresetSpec>,
}

pub static SPEC: LazyLock<Spec> = LazyLock::new(|| serde_json::from_str(SPEC_JSON).expect("presets.json is valid"));

pub fn preset(id: TextPresetId) -> &'static PresetSpec {
    SPEC.presets.get(&id).unwrap_or_else(|| &SPEC.presets[&TextPresetId::None])
}

fn bezier_coord(t: f64, p1: f64, p2: f64) -> f64 {
    let u = 1.0 - t;
    3.0 * u * u * t * p1 + 3.0 * u * t * t * p2 + t * t * t
}

pub fn ease(e: &Easing, x: f64) -> f64 {
    if x <= 0.0 {
        return 0.0;
    }
    if x >= 1.0 {
        return 1.0;
    }
    match *e {
        Easing::Linear => x,
        Easing::Hold => 0.0,
        Easing::Steps { count } => (x * count as f64).floor() / count as f64,
        Easing::CubicBezier { x1, y1, x2, y2 } => {
            let (mut lo, mut hi) = (0.0, 1.0);
            for _ in 0..40 {
                let mid = (lo + hi) / 2.0;
                if bezier_coord(mid, x1, x2) < x {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            bezier_coord((lo + hi) / 2.0, y1, y2)
        }
    }
}

fn sample_track(t: &Track, x: f64) -> f64 {
    let k = &t.keys;
    let (first, last) = (k[0], k[k.len() - 1]);
    if x <= first.0 {
        return first.1;
    }
    if x >= last.0 {
        return last.1;
    }
    for w in k.windows(2) {
        let ((t0, v0), (t1, v1)) = (w[0], w[1]);
        if x >= t0 && x <= t1 {
            return v0 + (v1 - v0) * ease(&t.ease, if t1 > t0 { (x - t0) / (t1 - t0) } else { 1.0 });
        }
    }
    last.1
}

pub fn jitter(n: i64) -> f64 {
    let h = (n as u32).wrapping_mul(2_654_435_761);
    (h as f64 / 4_294_967_296.0) * 2.0 - 1.0
}

#[derive(Debug, Clone, PartialEq)]
pub struct WordPlan {
    pub words: Vec<String>,
    pub chunk_of: Vec<usize>,
    pub starts: Vec<i64>,
}

pub fn plan_words(text: &str, duration: i64) -> WordPlan {
    let c = &SPEC.constants.words;
    let words: Vec<String> = text.split_whitespace().map(str::to_owned).collect();
    let mut chunk_of = Vec::with_capacity(words.len());
    let (mut chunk, mut count, mut chars) = (0usize, 0usize, 0usize);
    for w in &words {
        let len = w.chars().count();
        if count > 0 && (count >= c.max_words || chars + 1 + len > c.max_chars) {
            chunk += 1;
            count = 0;
            chars = 0;
        }
        chars += if count > 0 { 1 } else { 0 } + len;
        count += 1;
        chunk_of.push(chunk);
    }
    let weights: Vec<usize> = words.iter().map(|w| w.chars().count() + 1).collect();
    let total = weights.iter().sum::<usize>().max(1);
    let mut cum = 0usize;
    let starts = weights
        .iter()
        .map(|w| {
            let s = ((cum as f64 / total as f64) * duration as f64).floor() as i64;
            cum += w;
            s
        })
        .collect();
    WordPlan { words, chunk_of, starts }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AnimState {
    pub opacity: f64,
    pub scale: f64,
    pub dx: f64,
    pub dy: f64,
    pub rotation: f64,
    pub tracking: f64,
    pub slide: f64,
    pub typed: f64,
    pub rgb: f64,
    pub bar: f64,
    pub reveal: f64,
    pub shake: f64,
    pub jx: f64,
    pub jy: f64,
    pub visible_chars: usize,
    pub cursor_on: bool,
    pub active_word: i64,
    pub chunk: i64,
}

pub struct AnimClip<'a> {
    pub preset: TextPresetId,
    pub text: &'a str,
    pub duration: i64,
    pub anim_in: i64,
    pub anim_out: i64,
}

pub fn text_chars(text: &str) -> usize {
    text.chars().filter(|c| *c != '\n').count()
}

pub fn evaluate(c: &AnimClip, local: i64, fps: f64) -> AnimState {
    let p = preset(c.preset);
    let k = &SPEC.constants;
    let mut v: HashMap<Prop, f64> = HashMap::from([
        (Prop::Opacity, 1.0),
        (Prop::Scale, 1.0),
        (Prop::Dx, 0.0),
        (Prop::Dy, 0.0),
        (Prop::Rotation, 0.0),
        (Prop::Tracking, 0.0),
        (Prop::Slide, 0.0),
        (Prop::Typed, 1.0),
        (Prop::Rgb, 0.0),
        (Prop::Bar, 1.0),
        (Prop::Reveal, 1.0),
        (Prop::Shake, 0.0),
    ]);
    v.extend(p.rest.iter().map(|(a, b)| (*a, *b)));
    let mut apply = |tracks: &[Track], t: f64| {
        for tr in tracks {
            v.insert(tr.prop, sample_track(tr, t));
        }
    };
    if c.anim_in > 0 && local < c.anim_in {
        apply(&p.intro, local as f64 / c.anim_in as f64);
    }
    if let Some(post) = &p.post {
        if local >= c.anim_in && local < c.anim_in + post.frames {
            apply(&post.tracks, (local - c.anim_in) as f64 / post.frames as f64);
        }
    }
    let out_start = c.duration - c.anim_out;
    if c.anim_out > 0 && local >= out_start {
        apply(&p.out, ((local - out_start + 1) as f64 / c.anim_out as f64).min(1.0));
    }

    let (mut active_word, mut chunk) = (-1i64, -1i64);
    if p.words {
        let plan = plan_words(c.text, c.duration);
        let f = local.min(c.duration - 1).max(0);
        for (i, s) in plan.starts.iter().enumerate() {
            if *s <= f {
                active_word = i as i64;
            }
        }
        if active_word >= 0 {
            let ch = plan.chunk_of[active_word as usize];
            chunk = ch as i64;
            let first = plan.chunk_of.iter().position(|x| *x == ch).unwrap_or(0);
            let since = f - plan.starts[first];
            let pop_frames = ((k.words.pop_sec * fps).round() as i64).max(1);
            if first > 0 && since < pop_frames {
                let s = v[&Prop::Scale] * (k.words.pop_from + (1.0 - k.words.pop_from) * ease(&k.words.pop_ease, since as f64 / pop_frames as f64));
                v.insert(Prop::Scale, s);
            }
        }
    }

    let g = |p: Prop| v[&p];
    let total = text_chars(c.text);
    let visible_chars = (g(Prop::Typed) * total as f64 + 1e-9).floor() as usize;
    let blink_on = ((local as f64 / fps / k.cursor_blink_sec).floor() as i64).rem_euclid(2) == 0;
    let cursor_on = p.cursor && (g(Prop::Typed) < 1.0 || blink_on);
    let rgb = g(Prop::Rgb);
    let jx = g(Prop::Dx) + g(Prop::Shake) * jitter(local * 2) + if rgb > 0.0 { rgb * 0.3 * jitter(local * 2 + 7) } else { 0.0 };
    let jy = g(Prop::Dy) + g(Prop::Shake) * jitter(local * 2 + 1);

    AnimState {
        opacity: g(Prop::Opacity),
        scale: g(Prop::Scale),
        dx: g(Prop::Dx),
        dy: g(Prop::Dy),
        rotation: g(Prop::Rotation),
        tracking: g(Prop::Tracking),
        slide: g(Prop::Slide),
        typed: g(Prop::Typed),
        rgb,
        bar: g(Prop::Bar),
        reveal: g(Prop::Reveal),
        shake: g(Prop::Shake),
        jx,
        jy,
        visible_chars,
        cursor_on,
        active_word,
        chunk,
    }
}

pub fn transform_at(base: Transform, keyframes: &[TextKeyframe], local: i64) -> Transform {
    if keyframes.is_empty() {
        return base;
    }
    let mut out = base;
    for prop in [KeyframeProperty::X, KeyframeProperty::Y, KeyframeProperty::Scale, KeyframeProperty::Rotation, KeyframeProperty::Opacity] {
        let mut ks: Vec<&TextKeyframe> = keyframes.iter().filter(|k| k.property == prop).collect();
        if ks.is_empty() {
            continue;
        }
        ks.sort_by_key(|k| k.frame);
        let mut val = ks[0].value;
        if local >= ks[ks.len() - 1].frame {
            val = ks[ks.len() - 1].value;
        } else if local > ks[0].frame {
            for w in ks.windows(2) {
                let (a, b) = (w[0], w[1]);
                if local >= a.frame && local < b.frame {
                    val = a.value + (b.value - a.value) * ease(&a.easing, (local - a.frame) as f64 / (b.frame - a.frame) as f64);
                    break;
                }
            }
        }
        match prop {
            KeyframeProperty::X => out.x = val,
            KeyframeProperty::Y => out.y = val,
            KeyframeProperty::Scale => out.scale = val,
            KeyframeProperty::Rotation => out.rotation = val,
            _ => out.opacity = val,
        }
    }
    out
}

pub fn cursor_glyph(family: &str) -> &'static str {
    if family == "JetBrains Mono" { "\u{258C}" } else { "|" }
}
