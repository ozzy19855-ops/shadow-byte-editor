import table from "./fonts.json";

export interface FontFace {
  family: string;
  weight: number;
  /** Legacy (name ID 1) family libass matches on, e.g. "Inter ExtraBold". */
  assName: string;
  assBold: boolean;
  upm: number;
  winAscent: number;
  winDescent: number;
}

type Table = Record<string, Omit<FontFace, "family">[]>;
const FONTS = table as Table;

/** Bundled families first; the rest resolve through the OS in both preview and libass. */
export const BUNDLED_FAMILIES = Object.keys(FONTS);
export const SYSTEM_FAMILIES = ["Segoe UI", "Arial", "Arial Black", "Impact", "Georgia", "Consolas"];

// Typical sans metrics for fonts we do not ship (matches Arial closely).
const FALLBACK = { upm: 2048, winAscent: 1854, winDescent: 434 };

export const normalizeFamily = (f: string) => (f === "Inter Variable" ? "Inter" : f);

/** Nearest bundled weight, mirroring `face_for` in src-tauri/src/text/fonts.rs. */
export function fontFace(family: string, weight: number): FontFace {
  const fam = normalizeFamily(family);
  const faces = FONTS[fam];
  if (!faces?.length) return { family: fam, weight, assName: fam, assBold: weight >= 700, ...FALLBACK };
  let best = faces[0]!;
  for (const f of faces) if (Math.abs(f.weight - weight) < Math.abs(best.weight - weight)) best = f;
  return { family: fam, ...best };
}

/** Distance from a line's vertical centre to its baseline, in px, as libass lays it out. */
export const baselineOffset = (f: FontFace, sizePx: number) => (sizePx * (f.winAscent - f.winDescent)) / (2 * f.upm);
