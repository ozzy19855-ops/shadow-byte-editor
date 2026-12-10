import { clipEnd, type Clip, type Id, type MediaClip, type Project } from "../engine/model";
import { clipFailed, videoFrame } from "../media/engine";
import { imageFor } from "../media/images";
import { drawTextClip } from "../text/render";
import { mixAt, renderWindow } from "../engine/transitions";
import { cssFilter, vignetteAlpha } from "../engine/effects";
import { fpsValue } from "../engine/time";

export interface StageMediaState {
  jobs: Record<Id, { proxy?: number }>;
  missing: Record<Id, true>;
}

export interface StageBox {
  clipId: Id;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Anchor in stage pixels (transform x/y). */
  ax: number;
  ay: number;
}

/** Visible video-track clips at `frame`, bottom track first, earlier clips first within a track. */
export function visibleClips(p: Project, frame: number): Clip[] {
  const video = p.tracks.filter((t) => t.kind === "video");
  const anySolo = video.some((t) => t.solo);
  const order = [...video].reverse().filter((t) => (anySolo ? t.solo : !t.muted));
  const out: Clip[] = [];
  for (const t of order) {
    const here = Object.values(p.clips)
      .filter((c) => {
        if (c.trackId !== t.id) return false;
        if (c.type === "media") {
          const w = renderWindow(p, c);
          return w.from <= frame && frame < w.to;
        }
        return c.start <= frame && frame < clipEnd(c);
      })
      .sort((a, b) => a.start - b.start);
    out.push(...here);
  }
  return out;
}

const buffers = new Map<string, HTMLCanvasElement>();
function buffer(id: string, w: number, h: number) {
  let cv = buffers.get(id);
  if (!cv) {
    cv = document.createElement("canvas");
    buffers.set(id, cv);
  }
  if (cv.width !== w || cv.height !== h) {
    cv.width = w;
    cv.height = h;
  }
  return cv;
}

function drawVignette(ctx: CanvasRenderingContext2D, w: number, h: number, strength: number) {
  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.scale(w / 2, h / 2);
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, Math.SQRT2);
  for (let i = 0; i <= 16; i++) g.addColorStop(i / 16, `rgba(0,0,0,${vignetteAlpha(strength, i / 16)})`);
  ctx.fillStyle = g;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();
}

function placeholder(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, label: string, W: number, tone = "#52525B") {
  ctx.fillStyle = "#111113";
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = tone;
  ctx.font = `500 ${Math.max(10, 13 * (W / 960))}px "JetBrains Mono", monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, x + w / 2, y + h / 2);
}

function drawMedia(ctx: CanvasRenderingContext2D, p: Project, c: MediaClip, frame: number, W: number, H: number, media: StageMediaState): StageBox | null {
  const asset = p.assets[c.assetId];
  if (!asset || asset.kind === "audio") return null;
  const t = c.transform;
  const fx = c.effects;
  const cr = fx?.crop ?? { left: 0, top: 0, right: 0, bottom: 0 };
  const source = asset.kind === "image" ? imageFor(asset.path) : videoFrame(c.id);
  const srcW = source instanceof HTMLVideoElement ? source.videoWidth : source?.naturalWidth || asset.probe?.width || 16;
  const srcH = source instanceof HTMLVideoElement ? source.videoHeight : source?.naturalHeight || asset.probe?.height || 9;
  const fullAspect = (asset.probe?.width && asset.probe?.height ? asset.probe.width / asset.probe.height : srcW / srcH) || 16 / 9;
  const aspect = (fullAspect * (1 - cr.left - cr.right)) / Math.max(0.01, 1 - cr.top - cr.bottom);
  const mix = mixAt(p, c, frame);
  // Contain-fit into the frame, then apply the clip transform.
  let w = W;
  let h = W / aspect;
  if (h > H) {
    h = H;
    w = H * aspect;
  }
  w *= t.scale;
  h *= t.scale;
  const ax = t.x * W;
  const ay = t.y * H;
  const x = ax - w / 2;
  const y = ay - h / 2;

  ctx.save();
  ctx.globalAlpha = t.opacity * mix.alpha;
  ctx.translate(ax, ay);
  ctx.rotate((t.rotation * Math.PI) / 180);
  ctx.translate(-ax, -ay);
  if (media.missing[asset.id]) placeholder(ctx, x, y, w, h, "MEDIA OFFLINE", W, "#DC2626");
  else if (source) {
    // Grade into a clip-sized buffer first (same order as the export), then composite once with opacity.
    const bw = Math.max(1, Math.round(w));
    const bh = Math.max(1, Math.round(h));
    const buf = buffer(c.id, bw, bh);
    const b = buf.getContext("2d")!;
    b.clearRect(0, 0, bw, bh);
    b.imageSmoothingQuality = "high";
    b.filter = cssFilter(fx);
    b.drawImage(source, srcW * cr.left, srcH * cr.top, srcW * (1 - cr.left - cr.right), srcH * (1 - cr.top - cr.bottom), 0, 0, bw, bh);
    b.filter = "none";
    if (fx && fx.vignette > 0) drawVignette(b, bw, bh, fx.vignette);
    if (mix.dip > 0) {
      b.globalAlpha = mix.dip;
      b.fillStyle = mix.dipColor;
      b.fillRect(0, 0, bw, bh);
      b.globalAlpha = 1;
    }
    ctx.drawImage(buf, x, y, w, h);
  } else if (clipFailed(c.id) || asset.proxyStatus === "pending") {
    const pct = media.jobs[asset.id]?.proxy;
    placeholder(ctx, x, y, w, h, pct !== undefined ? `BUILDING PROXY ${Math.round(pct * 100)}%` : asset.proxyStatus === "failed" ? "PROXY FAILED" : "UNSUPPORTED IN PREVIEW", W);
  } else placeholder(ctx, x, y, w, h, "", W);
  ctx.restore();
  return { clipId: c.id, x, y, w, h, ax, ay };
}

/** Renders the program frame into a W×H canvas. */
export function drawStage(ctx: CanvasRenderingContext2D, p: Project, frame: number, W: number, H: number, media: StageMediaState): StageBox[] {
  const k = W / p.settings.width;
  const fps = fpsValue(p.settings.fps);
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, W, H);
  const boxes: StageBox[] = [];
  for (const c of visibleClips(p, frame)) {
    const box = c.type === "text" ? { clipId: c.id, ...drawTextClip(ctx, c, frame - c.start, fps, W, H, k) } : drawMedia(ctx, p, c, frame, W, H, media);
    if (box) boxes.push(box);
  }
  return boxes;
}

export function drawOverlay(ctx: CanvasRenderingContext2D, boxes: StageBox[], selection: readonly Id[], dpr: number, guides: { v: boolean; h: boolean }, W: number, H: number) {
  ctx.save();
  ctx.lineWidth = dpr;
  if (guides.v || guides.h) {
    ctx.strokeStyle = "#06B6D4";
    ctx.beginPath();
    if (guides.v) {
      ctx.moveTo(W / 2, 0);
      ctx.lineTo(W / 2, H);
    }
    if (guides.h) {
      ctx.moveTo(0, H / 2);
      ctx.lineTo(W, H / 2);
    }
    ctx.stroke();
  }
  for (const b of boxes) {
    if (!selection.includes(b.clipId)) continue;
    ctx.strokeStyle = "#DC2626";
    ctx.strokeRect(Math.round(b.x) + 0.5, Math.round(b.y) + 0.5, Math.round(b.w), Math.round(b.h));
    const hs = 6 * dpr;
    ctx.fillStyle = "#FAFAFA";
    for (const [hx, hy] of handles(b)) ctx.fillRect(hx - hs / 2, hy - hs / 2, hs, hs);
  }
  ctx.restore();
}

export const handles = (b: StageBox): [number, number][] => [
  [b.x, b.y],
  [b.x + b.w, b.y],
  [b.x, b.y + b.h],
  [b.x + b.w, b.y + b.h],
];
