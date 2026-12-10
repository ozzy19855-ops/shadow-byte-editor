import type { Project } from "../engine/model";
import type { TextMetrics } from "../ipc";
import { planWords, presetSpec } from "./anim";
import { fontFace } from "./fonts";

let ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;

function context() {
  if (!ctx) ctx = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(8, 8).getContext("2d") : document.createElement("canvas").getContext("2d");
  return ctx!;
}

/**
 * Widths the .ass compiler needs for shapes that wrap text (background pills),
 * measured at the clip's font size, scale 1 and no tracking, with the same
 * font files libass loads.
 */
export async function textMetrics(p: Project): Promise<Record<string, TextMetrics>> {
  await document.fonts.ready;
  const c = context();
  const out: Record<string, TextMetrics> = {};
  for (const clip of Object.values(p.clips)) {
    if (clip.type !== "text" || !clip.style.backgroundEnabled) continue;
    const face = fontFace(clip.style.fontFamily, clip.style.fontWeight);
    const font = `${face.weight} ${clip.style.fontSize}px "${face.family}", "Inter", sans-serif`;
    await document.fonts.load(font);
    c.font = font;
    c.letterSpacing = "0px";
    const w = (t: string) => c.measureText(t).width;
    if (presetSpec(clip.preset).words) {
      const plan = planWords(clip.text, clip.duration);
      const chunks: number[] = [];
      plan.words.forEach((word, i) => {
        const k = plan.chunkOf[i]!;
        chunks[k] = (chunks[k] ?? -w(" ")) + w(" ") + w(word);
      });
      out[clip.id] = { lines: [], chunks };
    } else out[clip.id] = { lines: clip.text.split("\n").map(w), chunks: [] };
  }
  return out;
}
