import type { ClipEffects } from "./model";

/** Vignette darkening at normalized radius r (centre 0, corners 1). Mirrored by the export's mask. */
export const VIGNETTE_INNER = 0.4;
export function vignetteAlpha(strength: number, r: number): number {
  const x = Math.max(0, Math.min(1, (r - VIGNETTE_INNER) / (1 - VIGNETTE_INNER)));
  return strength * x * x * (3 - 2 * x);
}

export const isNeutral = (e: ClipEffects | undefined) =>
  !e || (Math.abs(e.exposure) < 1e-4 && Math.abs(e.contrast - 1) < 1e-4 && Math.abs(e.saturation - 1) < 1e-4 && e.vignette < 1e-4 && e.crop.left + e.crop.top + e.crop.right + e.crop.bottom < 1e-4);

/** CSS filter string for the grade (canvas preview). */
export function cssFilter(e: ClipEffects | undefined): string {
  if (!e) return "none";
  const parts: string[] = [];
  if (Math.abs(e.exposure) > 1e-4) parts.push(`brightness(${Math.pow(2, e.exposure)})`);
  if (Math.abs(e.contrast - 1) > 1e-4) parts.push(`contrast(${e.contrast})`);
  if (Math.abs(e.saturation - 1) > 1e-4) parts.push(`saturate(${e.saturation})`);
  return parts.length ? parts.join(" ") : "none";
}

/** Reference implementation of the grade on one sRGB pixel (0..255), used by tests on both sides. */
export function gradePixel(e: ClipEffects, [r, g, b]: [number, number, number]): [number, number, number] {
  const k = Math.pow(2, e.exposure);
  let c = [r, g, b].map((v) => Math.min(255, v * k));
  c = c.map((v) => Math.max(0, Math.min(255, (v - 127.5) * e.contrast + 127.5)));
  const s = e.saturation;
  const [R, G, B] = c as [number, number, number];
  const m = [
    [0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s],
    [0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s],
    [0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s],
  ];
  return m.map((row) => Math.max(0, Math.min(255, row[0]! * R + row[1]! * G + row[2]! * B))) as [number, number, number];
}
