import { clipEnd, type Clip, type Project, type Track } from "../../engine/model";
import { framesToTimecode, timebase } from "../../engine/time";
import type { EditorState } from "../../state/store";
import { peakBetween, peaksFor } from "../../media/waveforms";
import { imageFor } from "../../media/images";
import { fpsValue } from "../../engine/time";
import { cutInto } from "../../engine/transitions";

export const RULER_H = 26;

export interface View {
  w: number;
  h: number;
  dpr: number;
  rowH: number;
  hoverFrame: number | null;
  hoverRow: number | null;
  drop: { row: number; start: number; duration: number } | null;
}

const C = {
  void: "#09090B",
  panel: "#111113",
  laneA: "#0C0C0E",
  laneB: "#0F0F11",
  line: "#27272A",
  lineStrong: "#3F3F46",
  fg: "#FAFAFA",
  fg2: "#A1A1AA",
  fg3: "#71717A",
  fg4: "#52525B",
  accent: "#DC2626",
};

const CLIP_COLORS = {
  video: { fill: "#152033", edge: "#2A3D5C", text: "#C3CCDB", wave: "rgba(120,150,200,0.55)" },
  audio: { fill: "#0E2219", edge: "#1E4633", text: "#B5D3C3", wave: "rgba(74,190,130,0.85)" },
  text: { fill: "#241418", edge: "#4D2229", text: "#E4C5C9", wave: "" },
};

/** Draws the clip's source waveform between y0 and y1, mirrored around the middle. */
function drawWave(ctx: CanvasRenderingContext2D, c: Clip, s: EditorState, x0: number, x1: number, y0: number, y1: number, color: string, clipW: number) {
  if (c.type !== "media") return;
  const asset = s.project.assets[c.assetId];
  const peaks = peaksFor(asset?.waveformPath);
  if (!peaks) return;
  const fps = fpsValue(s.project.settings.fps);
  const mid = (y0 + y1) / 2;
  const half = (y1 - y0) / 2;
  const from = Math.max(Math.floor(x0), 0);
  const to = Math.min(Math.ceil(x1), Math.floor(x0 + clipW));
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let px = from; px < to; px++) {
    const fa = xToFrame(px, s) - c.start;
    const fb = xToFrame(px + 1, s) - c.start;
    const a = (c.sourceIn + fa * c.speed) / fps;
    const b = (c.sourceIn + fb * c.speed) / fps;
    const amp = Math.sqrt(peakBetween(peaks, a, b)) * half;
    if (amp >= 0.5) ctx.rect(px, mid - amp, 1, amp * 2);
  }
  ctx.fill();
}

export const frameToX = (f: number, s: Pick<EditorState, "pxPerFrame" | "scrollX">) => f * s.pxPerFrame - s.scrollX;
export const xToFrame = (x: number, s: Pick<EditorState, "pxPerFrame" | "scrollX">) => (x + s.scrollX) / s.pxPerFrame;

function tickSpacing(fpsTb: number, ppf: number): { major: number; minor: number } {
  const sec = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600].map((n) => n * fpsTb);
  const candidates = [1, 2, 5, 10].filter((n) => n < fpsTb).concat(sec);
  const major = candidates.find((n) => n * ppf >= 96) ?? candidates[candidates.length - 1]!;
  const minor = [...candidates].reverse().find((n) => n < major && major % n === 0 && n * ppf >= 7) ?? major;
  return { major, minor };
}

const compactTc = (tc: string) => (tc.startsWith("00:") ? tc.slice(3) : tc);

function drawRuler(ctx: CanvasRenderingContext2D, s: EditorState, v: View) {
  ctx.fillStyle = C.panel;
  ctx.fillRect(0, 0, v.w, RULER_H);
  const fps = s.project.settings.fps;
  const { major, minor } = tickSpacing(timebase(fps), s.pxPerFrame);
  const first = Math.floor(xToFrame(0, s) / minor) * minor;
  const last = xToFrame(v.w, s);
  ctx.font = `500 10px "JetBrains Mono", monospace`;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  ctx.beginPath();
  for (let f = Math.max(0, first); f <= last; f += minor) {
    const x = Math.round(frameToX(f, s)) + 0.5;
    const isMajor = f % major === 0;
    ctx.moveTo(x, RULER_H);
    ctx.lineTo(x, RULER_H - (isMajor ? 10 : 4));
    if (isMajor) {
      ctx.fillStyle = C.fg3;
      ctx.fillText(compactTc(framesToTimecode(f, fps)), x + 4, 4);
    }
  }
  ctx.strokeStyle = C.lineStrong;
  ctx.lineWidth = 1;
  ctx.stroke();

  for (const m of s.project.markers) {
    const x = Math.round(frameToX(m.frame, s));
    if (x < -8 || x > v.w + 8) continue;
    ctx.fillStyle = m.color;
    ctx.beginPath();
    ctx.moveTo(x - 4, RULER_H - 10);
    ctx.lineTo(x + 4, RULER_H - 10);
    ctx.lineTo(x + 4, RULER_H - 5);
    ctx.lineTo(x, RULER_H - 1);
    ctx.lineTo(x - 4, RULER_H - 5);
    ctx.fill();
  }

  ctx.fillStyle = C.line;
  ctx.fillRect(0, RULER_H - 1, v.w, 1);
}

function hatch(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.strokeStyle = "rgba(255,255,255,0.035)";
  ctx.beginPath();
  for (let i = -h; i < w; i += 8) {
    ctx.moveTo(x + i, y + h);
    ctx.lineTo(x + i + h, y);
  }
  ctx.stroke();
  ctx.restore();
}

function clipLabel(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxW: number) {
  if (maxW < 14) return;
  let t = text;
  if (ctx.measureText(t).width > maxW) {
    while (t.length > 1 && ctx.measureText(t + "…").width > maxW) t = t.slice(0, -1);
    t += "…";
  }
  ctx.fillText(t, x, y);
}

function drawClip(ctx: CanvasRenderingContext2D, c: Clip, track: Track, top: number, s: EditorState, v: View, selected: boolean) {
  const x0 = frameToX(c.start, s);
  const x1 = frameToX(clipEnd(c), s);
  if (x1 < 0 || x0 > v.w) return;
  const x = Math.round(Math.max(x0, -2));
  const w = Math.max(2, Math.round(Math.min(x1, v.w + 2)) - x);
  const y = top + 2;
  const h = v.rowH - 4;
  const kind = c.type === "text" ? "text" : track.kind;
  const col = CLIP_COLORS[kind];
  const dim = track.muted;

  ctx.save();
  ctx.globalAlpha = dim ? 0.4 : 1;
  ctx.fillStyle = col.fill;
  ctx.beginPath();
  ctx.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, 2);
  ctx.fill();
  if (selected) {
    ctx.fillStyle = "rgba(255,255,255,0.06)";
    ctx.fill();
  }
  ctx.strokeStyle = selected ? C.accent : col.edge;
  ctx.lineWidth = 1;
  ctx.stroke();

  // Animation in/out wedges for text layers.
  if (c.type === "text" && h > 18) {
    ctx.fillStyle = "rgba(220,38,38,0.55)";
    const wi = Math.min(w / 2, c.animIn * s.pxPerFrame);
    const wo = Math.min(w / 2, c.animOut * s.pxPerFrame);
    if (wi >= 2) {
      ctx.beginPath();
      ctx.moveTo(x0 + 1, y + 1);
      ctx.lineTo(x0 + wi, y + 1);
      ctx.lineTo(x0 + 1, y + 6);
      ctx.fill();
    }
    if (wo >= 2) {
      ctx.beginPath();
      ctx.moveTo(x1 - 1, y + 1);
      ctx.lineTo(x1 - wo, y + 1);
      ctx.lineTo(x1 - 1, y + 6);
      ctx.fill();
    }
  }

  ctx.beginPath();
  ctx.rect(x + 1, y + 1, w - 2, h - 2);
  ctx.clip();
  let pad = Math.max(x0, 0) + 6;
  if (c.type === "media") {
    const asset = s.project.assets[c.assetId];
    if (asset && s.missing[asset.id]) {
      ctx.fillStyle = "rgba(220,38,38,0.18)";
      ctx.fillRect(x, y, w, h);
    }
    if (track.kind === "audio") drawWave(ctx, c, s, x0, x1, y + 16, y + h - 2, col.wave, x1 - x0);
    else {
      const thumb = imageFor(asset?.thumbnailPath);
      if (thumb && h > 20 && w > 40) {
        const th = h - 2;
        const tw = Math.min(th * (thumb.naturalWidth / thumb.naturalHeight), w * 0.5);
        ctx.globalAlpha *= 0.9;
        ctx.drawImage(thumb, Math.max(x0, 0) + 1, y + 1, tw, th);
        ctx.globalAlpha = dim ? 0.4 : 1;
        pad += tw;
      }
      if (asset?.kind === "video" && asset.probe?.audioCodec && h >= 34) drawWave(ctx, c, s, x0, x1, y + h * 0.62, y + h - 3, col.wave, x1 - x0);
    }
  }
  const label = c.type === "text" ? c.text.replace(/\n/g, " ") : c.name;
  ctx.fillStyle = col.text;
  ctx.font = `500 11px "Inter Variable", sans-serif`;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  const offline = c.type === "media" && s.missing[c.assetId];
  clipLabel(ctx, offline ? `OFFLINE · ${label}` : label, pad, y + 5, x + w - pad - 4);
  if (h >= 34 && track.kind !== "audio" && !(c.type === "media" && s.project.assets[c.assetId]?.probe?.audioCodec)) {
    ctx.fillStyle = C.fg4;
    ctx.font = `400 10px "JetBrains Mono", monospace`;
    clipLabel(ctx, compactTc(framesToTimecode(c.duration, s.project.settings.fps)), pad, y + h - 15, x + w - pad - 4);
  }
  ctx.restore();

  // Transition into this clip: a bow-tie spanning the transition window.
  if (c.type === "media") {
    const cut = cutInto(s.project, c);
    if (cut) {
      const a = frameToX(c.start - cut.pre, s);
      const b = frameToX(c.start + cut.post, s);
      const mid = frameToX(c.start, s);
      const ty = y + 1;
      const th = Math.min(10, h - 2);
      ctx.save();
      ctx.fillStyle = cut.kind === "crossfade" ? "rgba(220,38,38,0.85)" : cut.kind === "dipWhite" ? "rgba(250,250,250,0.85)" : "rgba(9,9,11,0.9)";
      ctx.strokeStyle = C.accent;
      ctx.beginPath();
      if (cut.hasPrev) {
        ctx.moveTo(a, ty);
        ctx.lineTo(mid, ty + th / 2);
        ctx.lineTo(a, ty + th);
        ctx.moveTo(b, ty);
        ctx.lineTo(mid, ty + th / 2);
        ctx.lineTo(b, ty + th);
      } else {
        ctx.moveTo(a, ty + th);
        ctx.lineTo(b, ty);
        ctx.lineTo(b, ty + th);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  // Keyframes on text layers.
  if (c.type === "text" && c.keyframes.length) {
    ctx.save();
    ctx.fillStyle = C.fg;
    const yy = y + h - 5;
    for (const f of new Set(c.keyframes.map((k) => k.frame))) {
      const kx = frameToX(c.start + f, s);
      if (kx < x || kx > x + w) continue;
      ctx.beginPath();
      ctx.moveTo(kx, yy - 3);
      ctx.lineTo(kx + 3, yy);
      ctx.lineTo(kx, yy + 3);
      ctx.lineTo(kx - 3, yy);
      ctx.fill();
    }
    ctx.restore();
  }
}

export function drawTimeline(ctx: CanvasRenderingContext2D, s: EditorState, v: View) {
  ctx.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
  ctx.fillStyle = C.void;
  ctx.fillRect(0, 0, v.w, v.h);

  const tracks = s.project.tracks;
  const byTrack = new Map<string, Clip[]>();
  for (const c of Object.values(s.project.clips)) byTrack.set(c.trackId, [...(byTrack.get(c.trackId) ?? []), c]);
  const selected = new Set(s.selection);
  const firstAudio = tracks.findIndex((t) => t.kind === "audio");

  tracks.forEach((t, i) => {
    const top = RULER_H + i * v.rowH;
    ctx.fillStyle = s.selectedTrackId === t.id ? "#141417" : i % 2 ? C.laneB : C.laneA;
    ctx.fillRect(0, top, v.w, v.rowH);
    if (t.locked) hatch(ctx, 0, top, v.w, v.rowH);
    ctx.fillStyle = i === firstAudio ? C.lineStrong : C.line;
    ctx.fillRect(0, top + v.rowH - 1, v.w, 1);
  });

  // Project end shading.
  const end = Object.values(s.project.clips).reduce((m, c) => Math.max(m, clipEnd(c)), 0);
  const endX = frameToX(end, s);
  if (endX < v.w) {
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.fillRect(Math.max(0, endX), RULER_H, v.w, v.h - RULER_H);
  }

  tracks.forEach((t, i) => {
    const top = RULER_H + i * v.rowH;
    for (const c of byTrack.get(t.id) ?? []) drawClip(ctx, c, t, top, s, v, selected.has(c.id));
  });

  drawRuler(ctx, s, v);

  // Marker lines through the lanes.
  ctx.fillStyle = "rgba(220,38,38,0.25)";
  for (const m of s.project.markers) {
    const x = Math.round(frameToX(m.frame, s));
    if (x >= 0 && x <= v.w) ctx.fillRect(x, RULER_H, 1, v.h - RULER_H);
  }

  if (s.snapGuide !== null) {
    const x = Math.round(frameToX(s.snapGuide, s)) + 0.5;
    ctx.strokeStyle = C.fg2;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(x, RULER_H);
    ctx.lineTo(x, v.h);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  if (s.tool === "blade" && v.hoverFrame !== null && v.hoverRow !== null) {
    const x = Math.round(frameToX(v.hoverFrame, s)) + 0.5;
    const top = RULER_H + v.hoverRow * v.rowH;
    ctx.strokeStyle = C.fg;
    ctx.beginPath();
    ctx.moveTo(x, top + 1);
    ctx.lineTo(x, top + v.rowH - 1);
    ctx.stroke();
  }

  if (v.drop) {
    const x = Math.round(frameToX(v.drop.start, s)) + 0.5;
    const w = Math.max(2, Math.round(v.drop.duration * s.pxPerFrame));
    const top = RULER_H + v.drop.row * v.rowH + 2.5;
    ctx.fillStyle = "rgba(250,250,250,0.06)";
    ctx.fillRect(x, top, w, v.rowH - 5);
    ctx.strokeStyle = C.fg2;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(x, top, w, v.rowH - 5);
    ctx.setLineDash([]);
  }

  // Playhead.
  const px = Math.round(frameToX(s.playhead, s)) + 0.5;
  if (px >= -6 && px <= v.w + 6) {
    ctx.fillStyle = C.accent;
    ctx.fillRect(px - 0.5, RULER_H - 2, 1, v.h);
    ctx.beginPath();
    ctx.moveTo(px - 5.5, 2);
    ctx.lineTo(px + 5.5, 2);
    ctx.lineTo(px + 5.5, RULER_H - 9);
    ctx.lineTo(px, RULER_H - 3);
    ctx.lineTo(px - 5.5, RULER_H - 9);
    ctx.closePath();
    ctx.fill();
  }
}

export function rowAt(y: number, rowH: number, trackCount: number): number | null {
  if (y < RULER_H) return null;
  const r = Math.floor((y - RULER_H) / rowH);
  return r >= 0 && r < trackCount ? r : null;
}

export function clipAt(p: Project, track: Track | undefined, frame: number): Clip | undefined {
  if (!track) return undefined;
  return Object.values(p.clips).find((c) => c.trackId === track.id && c.start <= frame && frame < clipEnd(c));
}
