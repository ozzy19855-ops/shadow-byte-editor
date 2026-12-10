import { describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ease, evaluate, jitter, planWords, transformAt, type AnimClip } from "./anim";
import type { TextKeyframe, TextPresetId } from "../engine/model";
import { fontFace, baselineOffset } from "./fonts";

const FIXTURE = fileURLToPath(new URL("../../src-tauri/tests/fixtures/anim_samples.json", import.meta.url));
const PRESETS: TextPresetId[] = ["none", "popOvershoot", "maskedSlideUp", "typewriterCrisp", "rgbSplitGlitch", "wordHighlight", "lowerThirdMinimal", "impactSlam", "fadeTrack"];
const FRAMES = [0, 1, 2, 3, 5, 8, 10, 13, 15, 19, 20, 21, 22, 23, 24, 40, 60, 61, 100, 164, 165, 170, 178, 179];
const TEXT = "this is how every word pops on beat\nline two";
const KEYS: TextKeyframe[] = [
  { id: "a", frame: 0, property: "x", value: 0.2, easing: { type: "cubicBezier", x1: 0.42, y1: 0, x2: 0.58, y2: 1 } },
  { id: "b", frame: 60, property: "x", value: 0.8, easing: { type: "linear" } },
  { id: "c", frame: 30, property: "opacity", value: 1, easing: { type: "hold" } },
  { id: "d", frame: 90, property: "opacity", value: 0.25, easing: { type: "linear" } },
];

export function samples() {
  const out: Record<string, unknown> = {};
  for (const preset of PRESETS) {
    const clip: AnimClip = { preset, text: TEXT, duration: 180, animIn: 20, animOut: 15 };
    out[preset] = FRAMES.map((f) => ({ frame: f, ...evaluate(clip, f, 60) }));
  }
  const base = { x: 0.5, y: 0.5, scale: 1, rotation: 0, opacity: 1 };
  out.keyframes = FRAMES.map((f) => ({ frame: f, ...transformAt(base, KEYS, f) }));
  out.words = planWords("Every single word here gets its moment on screen, right?", 240);
  out.jitter = [0, 1, 2, 7, 123456, 4000000].map(jitter);
  out.ease = [0.1, 0.25, 0.5, 0.75, 0.9].map((x) => ease({ type: "cubicBezier", x1: 0.34, y1: 1.56, x2: 0.64, y2: 1 }, x));
  return out;
}

describe("easing", () => {
  it("matches CSS cubic-bezier landmarks", () => {
    const e = { type: "cubicBezier" as const, x1: 0.42, y1: 0, x2: 0.58, y2: 1 };
    expect(ease(e, 0.5)).toBeCloseTo(0.5, 6);
    const overshoot = { type: "cubicBezier" as const, x1: 0.34, y1: 1.56, x2: 0.64, y2: 1 };
    expect(Math.max(...Array.from({ length: 99 }, (_, i) => ease(overshoot, (i + 1) / 100)))).toBeGreaterThan(1.05);
    expect(ease({ type: "steps", count: 3 }, 0.5)).toBeCloseTo(1 / 3);
  });
});

describe("presets", () => {
  const clip = (preset: TextPresetId): AnimClip => ({ preset, text: "hello world", duration: 120, animIn: 12, animOut: 8 });

  it("rest at the middle of every clip", () => {
    for (const p of ["popOvershoot", "maskedSlideUp", "impactSlam", "lowerThirdMinimal"] as TextPresetId[]) {
      const s = evaluate(clip(p), 60, 60);
      expect([s.opacity, s.scale, s.slide, s.bar, s.reveal]).toEqual([1, 1, 0, 1, 1]);
    }
    expect(evaluate(clip("fadeTrack"), 60, 60).tracking).toBeCloseTo(0.08);
  });

  it("pop overshoots past 1.0 before settling", () => {
    const peak = Math.max(...Array.from({ length: 12 }, (_, f) => evaluate(clip("popOvershoot"), f, 60).scale));
    expect(peak).toBeGreaterThan(1.02);
    expect(evaluate(clip("popOvershoot"), 0, 60).scale).toBeCloseTo(0.6);
  });

  it("slam shakes only for the post frames", () => {
    const c = clip("impactSlam");
    expect(evaluate(c, 12, 60).shake).toBeGreaterThan(0);
    expect(evaluate(c, 15, 60).shake).toBe(0);
  });

  it("typewriter reveals characters and blinks afterwards", () => {
    const c = clip("typewriterCrisp");
    expect(evaluate(c, 0, 60).visibleChars).toBe(0);
    expect(evaluate(c, 6, 60).visibleChars).toBe(5);
    expect(evaluate(c, 30, 60).visibleChars).toBe(11);
    expect(evaluate(c, 20, 60).cursorOn).toBe(true);
    expect(evaluate(c, 40, 60).cursorOn).toBe(false);
  });

  it("last frame of an out animation is fully gone", () => {
    expect(evaluate(clip("popOvershoot"), 119, 60).opacity).toBe(0);
  });
});

describe("word plan", () => {
  it("chunks in threes and times words by length", () => {
    const p = planWords("one two three four five", 100);
    expect(p.chunkOf).toEqual([0, 0, 0, 1, 1]);
    expect(p.starts[0]).toBe(0);
    expect(p.starts).toEqual([...p.starts].sort((a, b) => a - b));
    const c = evaluate({ preset: "wordHighlight", text: "one two three four five", duration: 100, animIn: 0, animOut: 0 }, 99, 60);
    expect([c.activeWord, c.chunk]).toEqual([4, 1]);
  });

  it("breaks long words into their own chunk", () => {
    expect(planWords("extraordinarily long words", 60).chunkOf).toEqual([0, 1, 1]);
  });
});

describe("fonts", () => {
  it("resolves nearest bundled weight and libass baseline", () => {
    const f = fontFace("Inter", 850);
    expect(f.assName === "Inter ExtraBold" || f.assName === "Inter Black").toBe(true);
    expect(fontFace("Inter Variable", 700)).toMatchObject({ assName: "Inter", assBold: true });
    expect(baselineOffset(fontFace("Inter", 400), 100)).toBeCloseTo((100 * (1984 - 494)) / 4096);
  });
});

describe("cross-language fixture", () => {
  it("matches the samples the Rust port is tested against", () => {
    const s = JSON.parse(JSON.stringify(samples()));
    if (process.env.WRITE_FIXTURE) writeFileSync(FIXTURE, JSON.stringify(s, null, 1) + "\n");
    expect(JSON.parse(readFileSync(FIXTURE, "utf8"))).toEqual(s);
  });
});
