import { useEffect, useRef } from "react";
import { createProject, createTextClip } from "../engine/factory";
import type { TextPresetId } from "../engine/model";
import { drawTextClip } from "../text/render";

const VIRTUAL_W = 520;
const FPS = 60;
const DURATION = 110;
const project = createProject("preview");

/** Live render of a preset with the real text engine; animates on hover. */
export function PresetPreview({ preset, hover }: { preset: TextPresetId; hover: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = ref.current!;
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth * dpr;
    const h = cv.clientHeight * dpr;
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext("2d")!;
    const clip = createTextClip(project, "t", 0, preset, DURATION);
    if (preset === "wordHighlight") {
      clip.text = "every word pops";
      clip.style.fontSize *= 0.8;
    }
    const k = w / VIRTUAL_W;
    const frameAt = (f: number) => {
      ctx.fillStyle = "#09090B";
      ctx.fillRect(0, 0, w, h);
      drawTextClip(ctx, clip, f, FPS, w, h, k);
    };
    const rest = Math.min(DURATION - clip.animOut - 1, clip.animIn + (preset === "wordHighlight" ? 40 : 4));
    if (!hover) {
      frameAt(rest);
      const onFonts = () => frameAt(rest);
      document.fonts.addEventListener("loadingdone", onFonts);
      void document.fonts.ready.then(onFonts);
      return () => document.fonts.removeEventListener("loadingdone", onFonts);
    }
    let raf = 0;
    const t0 = performance.now();
    const loop = (now: number) => {
      const f = Math.floor(((now - t0) / 1000) * FPS) % (DURATION + 24);
      frameAt(Math.min(f, DURATION - 1));
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [preset, hover]);

  return <canvas ref={ref} className="block aspect-video w-full" />;
}
