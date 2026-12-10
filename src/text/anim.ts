// Kinetic text evaluation. src-tauri/src/text/anim.rs is a line-for-line
// port; both read presets.json and are checked against the same sampled
// fixture, so the canvas preview and the exported .ass agree frame by frame.

import spec from "./presets.json";
import type { Easing, KeyframeProperty, TextKeyframe, TextPresetId, Transform } from "../engine/model";

export type AnimProp = "opacity" | "scale" | "dx" | "dy" | "rotation" | "tracking" | "slide" | "typed" | "rgb" | "bar" | "reveal" | "shake";

interface Track {
  prop: AnimProp;
  keys: [number, number][];
  ease: Easing;
}

interface PresetSpec {
  in: Track[];
  out: Track[];
  post?: { frames: number; tracks: Track[] };
  rest?: Partial<Record<AnimProp, number>>;
  mask?: boolean;
  cursor?: boolean;
  words?: boolean;
  lowerThird?: boolean;
}

export const C = spec.constants;
export const PRESETS = spec.presets as unknown as Record<TextPresetId, PresetSpec>;
export const presetSpec = (id: TextPresetId): PresetSpec => PRESETS[id] ?? PRESETS.none;

// ---------------------------------------------------------------------------
// Easing. Bisection with a fixed iteration count so Rust gets bit-identical results.

function bezierCoord(t: number, p1: number, p2: number): number {
  const u = 1 - t;
  return 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t;
}

export function ease(e: Easing, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  switch (e.type) {
    case "linear":
      return x;
    case "hold":
      return 0;
    case "steps":
      return Math.floor(x * e.count) / e.count;
    case "cubicBezier": {
      let lo = 0;
      let hi = 1;
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        if (bezierCoord(mid, e.x1, e.x2) < x) lo = mid;
        else hi = mid;
      }
      return bezierCoord((lo + hi) / 2, e.y1, e.y2);
    }
  }
}

function sampleTrack(t: Track, x: number): number {
  const k = t.keys;
  const first = k[0]!;
  const last = k[k.length - 1]!;
  if (x <= first[0]) return first[1];
  if (x >= last[0]) return last[1];
  for (let i = 0; i < k.length - 1; i++) {
    const [t0, v0] = k[i]!;
    const [t1, v1] = k[i + 1]!;
    if (x >= t0 && x <= t1) return v0 + (v1 - v0) * ease(t.ease, t1 > t0 ? (x - t0) / (t1 - t0) : 1);
  }
  return last[1];
}

/** Deterministic jitter in [-1, 1). Same bits as `jitter` in anim.rs. */
export function jitter(n: number): number {
  const h = Math.imul(n >>> 0, 2654435761) >>> 0;
  return (h / 4294967296) * 2 - 1;
}

// ---------------------------------------------------------------------------
// Word-highlight captions

export interface WordPlan {
  words: string[];
  /** Chunk index for each word. */
  chunkOf: number[];
  /** First frame each word becomes active. */
  starts: number[];
}

const cpLen = (s: string) => [...s].length;

export function planWords(text: string, duration: number): WordPlan {
  const words = text.split(/\s+/).filter(Boolean);
  const chunkOf: number[] = [];
  let chunk = 0;
  let count = 0;
  let chars = 0;
  for (const w of words) {
    const len = cpLen(w);
    if (count > 0 && (count >= C.words.maxWords || chars + 1 + len > C.words.maxChars)) {
      chunk++;
      count = 0;
      chars = 0;
    }
    chars += (count > 0 ? 1 : 0) + len;
    count++;
    chunkOf.push(chunk);
  }
  const weights = words.map((w) => cpLen(w) + 1);
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  let cum = 0;
  const starts = weights.map((w) => {
    const s = Math.floor((cum / total) * duration);
    cum += w;
    return s;
  });
  return { words, chunkOf, starts };
}

// ---------------------------------------------------------------------------
// Evaluation

export interface AnimState {
  opacity: number;
  scale: number;
  dx: number;
  dy: number;
  rotation: number;
  tracking: number;
  slide: number;
  typed: number;
  rgb: number;
  bar: number;
  reveal: number;
  shake: number;
  /** Offsets in em, already including shake/glitch jitter. */
  jx: number;
  jy: number;
  visibleChars: number;
  cursorOn: boolean;
  activeWord: number;
  chunk: number;
}

export interface AnimClip {
  preset: TextPresetId;
  text: string;
  duration: number;
  animIn: number;
  animOut: number;
}

const DEFAULTS: Record<AnimProp, number> = { opacity: 1, scale: 1, dx: 0, dy: 0, rotation: 0, tracking: 0, slide: 0, typed: 1, rgb: 0, bar: 1, reveal: 1, shake: 0 };

export const textChars = (text: string) => cpLen(text.replace(/\n/g, ""));

export function evaluate(c: AnimClip, local: number, fps: number): AnimState {
  const p = presetSpec(c.preset);
  const v: Record<AnimProp, number> = { ...DEFAULTS, ...(p.rest ?? {}) };
  const apply = (tracks: Track[], t: number) => {
    for (const tr of tracks) v[tr.prop] = sampleTrack(tr, t);
  };
  if (c.animIn > 0 && local < c.animIn) apply(p.in, local / c.animIn);
  if (p.post && local >= c.animIn && local < c.animIn + p.post.frames) apply(p.post.tracks, (local - c.animIn) / p.post.frames);
  const outStart = c.duration - c.animOut;
  if (c.animOut > 0 && local >= outStart) apply(p.out, Math.min(1, (local - outStart + 1) / c.animOut));

  let activeWord = -1;
  let chunk = -1;
  if (p.words) {
    const plan = planWords(c.text, c.duration);
    const f = Math.max(0, Math.min(c.duration - 1, local));
    for (let i = 0; i < plan.starts.length; i++) if (plan.starts[i]! <= f) activeWord = i;
    if (activeWord >= 0) {
      chunk = plan.chunkOf[activeWord]!;
      const first = plan.chunkOf.indexOf(chunk);
      const since = f - plan.starts[first]!;
      const popFrames = Math.max(1, Math.round(C.words.popSec * fps));
      if (first > 0 && since < popFrames) v.scale *= C.words.popFrom + (1 - C.words.popFrom) * ease(C.words.popEase as Easing, since / popFrames);
    }
  }

  const total = textChars(c.text);
  const visibleChars = Math.floor(v.typed * total + 1e-9);
  const cursorOn = v.typed < 1 || Math.floor(local / fps / C.cursorBlinkSec) % 2 === 0;
  const jx = v.dx + v.shake * jitter(local * 2) + (v.rgb > 0 ? v.rgb * 0.3 * jitter(local * 2 + 7) : 0);
  const jy = v.dy + v.shake * jitter(local * 2 + 1);

  return { ...v, jx, jy, visibleChars, cursorOn: !!p.cursor && cursorOn, activeWord, chunk };
}

// ---------------------------------------------------------------------------
// User keyframes on the base transform

const TRANSFORM_PROPS: KeyframeProperty[] = ["x", "y", "scale", "rotation", "opacity"];

export function transformAt(base: Transform, keyframes: readonly TextKeyframe[], local: number): Transform {
  if (!keyframes.length) return base;
  const out = { ...base };
  for (const prop of TRANSFORM_PROPS) {
    const ks = keyframes.filter((k) => k.property === prop).sort((a, b) => a.frame - b.frame);
    if (!ks.length) continue;
    let val = ks[0]!.value;
    if (local >= ks[ks.length - 1]!.frame) val = ks[ks.length - 1]!.value;
    else if (local > ks[0]!.frame) {
      for (let i = 0; i < ks.length - 1; i++) {
        const a = ks[i]!;
        const b = ks[i + 1]!;
        if (local >= a.frame && local < b.frame) {
          val = a.value + (b.value - a.value) * ease(a.easing, (local - a.frame) / (b.frame - a.frame));
          break;
        }
      }
    }
    (out as Record<string, number>)[prop] = val;
  }
  return out;
}

/** Cursor glyph: a block for fonts that have one, a bar otherwise. */
export const cursorGlyph = (family: string) => (family === "JetBrains Mono" ? "▌" : "|");
