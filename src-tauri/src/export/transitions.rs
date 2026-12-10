//! Port of `src/engine/transitions.ts` (resolution and windows; the ramps
//! themselves become ffmpeg fade/afade filters in the compiler).

use crate::model::{Clip, MediaClip, Project, TransitionKind};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Cut {
    pub kind: TransitionKind,
    pub duration: i64,
    pub pre: i64,
    pub post: i64,
    pub has_prev: bool,
}

fn media(p: &Project) -> impl Iterator<Item = &MediaClip> {
    p.clips.values().filter_map(|c| match c {
        Clip::Media(m) => Some(m),
        _ => None,
    })
}

pub fn prev_adjacent<'a>(p: &'a Project, c: &MediaClip) -> Option<&'a MediaClip> {
    media(p).find(|x| x.track_id == c.track_id && x.id != c.id && x.start + x.duration == c.start)
}

pub fn next_adjacent<'a>(p: &'a Project, c: &MediaClip) -> Option<&'a MediaClip> {
    media(p).find(|x| x.track_id == c.track_id && x.id != c.id && x.start == c.start + c.duration)
}

pub fn cut_into(p: &Project, c: &MediaClip) -> Option<Cut> {
    let t = c.transition_in?;
    if t.duration < 2 {
        return None;
    }
    let a = prev_adjacent(p, c);
    let max = a.map(|a| a.duration.min(c.duration)).unwrap_or(c.duration);
    let duration = t.duration.min(max).max(2);
    Some(match a {
        None => Cut { kind: t.kind, duration, pre: 0, post: duration, has_prev: false },
        Some(_) => {
            let pre = duration / 2;
            Cut { kind: t.kind, duration, pre, post: duration - pre, has_prev: true }
        }
    })
}

/// The cut out of `c` into the clip that follows it, when that cut has a transition.
pub fn cut_out<'a>(p: &'a Project, c: &MediaClip) -> Option<(&'a MediaClip, Cut)> {
    let next = next_adjacent(p, c)?;
    let cut = cut_into(p, next)?;
    cut.has_prev.then_some((next, cut))
}

pub fn render_window(p: &Project, c: &MediaClip) -> (i64, i64) {
    let mut from = c.start;
    let mut to = c.start + c.duration;
    if let Some(cut) = cut_into(p, c) {
        if cut.has_prev && cut.kind == TransitionKind::Crossfade {
            from -= cut.pre;
        }
    }
    if let Some((_, cut)) = cut_out(p, c) {
        if cut.kind == TransitionKind::Crossfade {
            to += cut.post;
        }
    }
    (from, to)
}
