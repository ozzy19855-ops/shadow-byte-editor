// Transition maths shared by preview and export (src-tauri/src/export/transitions.rs).
//
// A transition lives on the incoming clip B and is centred on the cut with
// the clip A that ends exactly at B's start on the same track:
//   crossfade: B starts `pre` frames early and fades in over A; A keeps
//              playing `post` frames past its end underneath. Missing source
//              frames are held (first/last frame).
//   dipBlack / dipWhite: A blends to the colour over its last `pre` frames,
//              B blends back from it over its first `post` frames.
// Without an adjacent A, a crossfade fades B in from transparent and a dip
// fades B in from the colour, both over the full duration.
// Ramps are linear in frame time: value(f) = (f - rampStart) / length, which
// is exactly what ffmpeg's fade/afade compute from frame timestamps.

import { clipEnd, type Clip, type MediaClip, type Project, type TransitionKind } from "./model";

export interface Cut {
  kind: TransitionKind;
  /** Total frames, clamped to what both clips can hold. */
  duration: number;
  /** Frames before the cut. */
  pre: number;
  /** Frames after the cut. */
  post: number;
  hasPrev: boolean;
}

const isMedia = (c: Clip | undefined): c is MediaClip => !!c && c.type === "media";

export function prevAdjacent(p: Project, c: MediaClip): MediaClip | undefined {
  return Object.values(p.clips).find((x): x is MediaClip => isMedia(x) && x.trackId === c.trackId && x.id !== c.id && clipEnd(x) === c.start);
}

export function nextAdjacent(p: Project, c: MediaClip): MediaClip | undefined {
  return Object.values(p.clips).find((x): x is MediaClip => isMedia(x) && x.trackId === c.trackId && x.id !== c.id && x.start === clipEnd(c));
}

/** Resolved transition into `c`, or null. */
export function cutInto(p: Project, c: MediaClip): Cut | null {
  const t = c.transitionIn;
  if (!t || t.duration < 2) return null;
  const a = prevAdjacent(p, c);
  const max = a ? Math.min(a.duration, c.duration) : c.duration;
  const duration = Math.max(2, Math.min(Math.round(t.duration), max));
  if (!a) return { kind: t.kind, duration, pre: 0, post: duration, hasPrev: false };
  const pre = Math.floor(duration / 2);
  return { kind: t.kind, duration, pre, post: duration - pre, hasPrev: true };
}

/** Frames [from, to) during which the clip must be rendered. */
export function renderWindow(p: Project, c: MediaClip): { from: number; to: number } {
  let from = c.start;
  let to = clipEnd(c);
  const inCut = cutInto(p, c);
  if (inCut?.hasPrev && inCut.kind === "crossfade") from -= inCut.pre;
  const next = nextAdjacent(p, c);
  const outCut = next ? cutInto(p, next) : null;
  if (outCut?.hasPrev && outCut.kind === "crossfade") to += outCut.post;
  return { from, to };
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

export interface Mix {
  /** Opacity multiplier (crossfades). */
  alpha: number;
  /** Amount blended toward `dipColor` (0..1). */
  dip: number;
  dipColor: "#000000" | "#FFFFFF";
  /** Audio gain multiplier. */
  gain: number;
}

export function mixAt(p: Project, c: MediaClip, f: number): Mix {
  const m: Mix = { alpha: 1, dip: 0, dipColor: "#000000", gain: 1 };
  const inCut = cutInto(p, c);
  if (inCut) {
    const color = inCut.kind === "dipWhite" ? "#FFFFFF" : "#000000";
    if (inCut.kind === "crossfade") {
      const a = clamp01((f - (c.start - inCut.pre)) / inCut.duration);
      m.alpha = a;
      m.gain *= a;
    } else {
      const d = clamp01(1 - (f - c.start) / inCut.post);
      m.dip = d;
      m.dipColor = color;
      m.gain *= 1 - d;
    }
  }
  const next = nextAdjacent(p, c);
  const outCut = next ? cutInto(p, next) : null;
  if (next && outCut?.hasPrev) {
    if (outCut.kind === "crossfade") {
      m.gain *= 1 - clamp01((f - (next.start - outCut.pre)) / outCut.duration);
    } else {
      const d = clamp01((f - (clipEnd(c) - outCut.pre)) / outCut.pre);
      if (d > m.dip) {
        m.dip = d;
        m.dipColor = outCut.kind === "dipWhite" ? "#FFFFFF" : "#000000";
      }
      m.gain *= 1 - d;
    }
  }
  return m;
}
