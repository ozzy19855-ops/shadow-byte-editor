import type { Easing, TextPresetId, TextStyle } from "../engine/model";

export interface TextPreset {
  id: TextPresetId;
  label: string;
  /** Default intro length in milliseconds. */
  inMs: number;
  outMs: number;
  easing: Easing;
  style: Partial<TextStyle>;
  sample: string;
  /** Normalized default position. */
  position: { x: number; y: number };
}

const bezier = (x1: number, y1: number, x2: number, y2: number): Easing => ({ type: "cubicBezier", x1, y1, x2, y2 });

export const TEXT_PRESETS: readonly TextPreset[] = [
  {
    id: "popOvershoot",
    label: "Pop Overshoot",
    inMs: 180,
    outMs: 120,
    easing: bezier(0.34, 1.56, 0.64, 1),
    style: { fontWeight: 800, fontSize: 96 },
    sample: "POP",
    position: { x: 0.5, y: 0.5 },
  },
  {
    id: "maskedSlideUp",
    label: "Masked Slide Up",
    inMs: 420,
    outMs: 300,
    easing: bezier(0.16, 1, 0.3, 1),
    style: { fontWeight: 700, fontSize: 84 },
    sample: "Slide Up",
    position: { x: 0.5, y: 0.5 },
  },
  {
    id: "typewriterCrisp",
    label: "Typewriter Crisp",
    inMs: 900,
    outMs: 200,
    easing: { type: "steps", count: 12 },
    style: { fontFamily: "JetBrains Mono", fontWeight: 500, fontSize: 64 },
    sample: "typing...",
    position: { x: 0.5, y: 0.5 },
  },
  {
    id: "rgbSplitGlitch",
    label: "RGB Split Glitch",
    inMs: 100,
    outMs: 100,
    easing: { type: "steps", count: 3 },
    style: { fontWeight: 800, fontSize: 96 },
    sample: "GLITCH",
    position: { x: 0.5, y: 0.5 },
  },
  {
    id: "wordHighlight",
    label: "Word-Highlight Captions",
    inMs: 120,
    outMs: 80,
    easing: bezier(0.2, 0.8, 0.2, 1),
    style: { fontWeight: 800, fontSize: 72, strokeEnabled: true, strokeWidth: 6, stroke: "#09090B", highlight: "#FACC15" },
    sample: "this is how every word pops on beat",
    position: { x: 0.5, y: 0.78 },
  },
  {
    id: "lowerThirdMinimal",
    label: "Lower Third Minimal",
    inMs: 500,
    outMs: 300,
    easing: bezier(0.16, 1, 0.3, 1),
    style: { fontWeight: 600, fontSize: 48, align: "left" },
    sample: "Name Surname\nCreator · Channel",
    position: { x: 0.28, y: 0.82 },
  },
  {
    id: "impactSlam",
    label: "Impact Slam",
    inMs: 140,
    outMs: 120,
    easing: bezier(0.7, 0, 0.84, 0),
    style: { fontWeight: 900, fontSize: 120 },
    sample: "SLAM",
    position: { x: 0.5, y: 0.5 },
  },
  {
    id: "fadeTrack",
    label: "Smooth Fade & Track",
    inMs: 700,
    outMs: 500,
    easing: bezier(0.22, 1, 0.36, 1),
    style: { fontWeight: 500, fontSize: 72, letterSpacing: 0 },
    sample: "Fade & Track",
    position: { x: 0.5, y: 0.5 },
  },
];

export const presetById = (id: TextPresetId) => TEXT_PRESETS.find((p) => p.id === id);

export const DEFAULT_TEXT_STYLE: TextStyle = {
  fontFamily: "Inter",
  fontWeight: 700,
  fontSize: 80,
  fill: "#FAFAFA",
  strokeEnabled: false,
  stroke: "#09090B",
  strokeWidth: 4,
  backgroundEnabled: false,
  background: "#09090B",
  align: "center",
  letterSpacing: 0,
};
