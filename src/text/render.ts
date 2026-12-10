// Canvas renderer for text layers. Geometry mirrors the .ass generator in
// src-tauri/src/text/ass.rs: same line heights, libass-style baselines,
// same mask rectangles and offsets, all derived from anim.ts state.

import type { TextClip } from "../engine/model";
import { C, cursorGlyph, evaluate, planWords, presetSpec, transformAt } from "./anim";
import { baselineOffset, fontFace } from "./fonts";

export interface TextBox {
  x: number;
  y: number;
  w: number;
  h: number;
  ax: number;
  ay: number;
}

interface Line {
  text: string;
  size: number;
  cy: number;
  color: string;
  lh: number;
}

const fontCss = (family: string, weight: number, size: number) => `${weight} ${size}px "${family}", "Inter", sans-serif`;

function measure(ctx: CanvasRenderingContext2D, text: string, family: string, weight: number, size: number, trackingEm: number) {
  ctx.font = fontCss(family, weight, size);
  ctx.letterSpacing = `${trackingEm * size}px`;
  return ctx.measureText(text).width;
}

/** Vertical layout of a clip's lines around the anchor (unrotated space). */
function layoutLines(clip: TextClip, size: number, ay: number): Line[] {
  const s = clip.style;
  const p = presetSpec(clip.preset);
  const lh = size * C.lineHeight;
  if (p.words) {
    return [{ text: "", size, cy: ay, color: s.fill, lh }];
  }
  const raw = clip.text.split("\n");
  if (p.lowerThird) {
    const subSize = size * C.lowerThird.subScale;
    const subLh = subSize * C.lineHeight;
    const total = lh + (raw.length - 1) * subLh;
    const top = ay - total / 2;
    return raw.map((text, i) =>
      i === 0 ? { text, size, cy: top + lh / 2, color: s.fill, lh } : { text, size: subSize, cy: top + lh + subLh * (i - 0.5), color: C.lowerThird.subColor, lh: subLh },
    );
  }
  const top = ay - (lh * raw.length) / 2;
  return raw.map((text, i) => ({ text, size, cy: top + lh * (i + 0.5), color: s.fill, lh }));
}

/** Draws one text layer at a clip-local frame. Returns the rest-state box for canvas handles. */
export function drawTextClip(ctx: CanvasRenderingContext2D, clip: TextClip, local: number, fps: number, W: number, H: number, k: number): TextBox {
  const s = clip.style;
  const p = presetSpec(clip.preset);
  const face = fontFace(s.fontFamily, s.fontWeight);
  const fam = face.family;
  const tf = transformAt(clip.transform, clip.keyframes, local);
  const st = evaluate(clip, local, fps);
  const em = s.fontSize * tf.scale * k;
  const size = em * st.scale;
  const ax = tf.x * W + st.jx * em;
  const ay = tf.y * H + st.jy * em;
  const tracking = s.letterSpacing + st.tracking;
  const align = p.lowerThird ? "left" : s.align;
  const lines = layoutLines(clip, size, ay);

  // Rest-state box (no animation) so handles do not jump while scrubbing an intro.
  const restSize = em;
  const restLines = layoutLines(clip, restSize, tf.y * H);
  const restWidths = restLines.map((l) => measure(ctx, p.words ? clip.text.replace(/\n/g, " ") : l.text, fam, face.weight, l.size, s.letterSpacing + (p.rest?.tracking ?? 0)));
  const rw = Math.max(1, ...restWidths);
  const rTop = restLines[0]!.cy - restLines[0]!.lh / 2;
  const rBottom = restLines[restLines.length - 1]!.cy + restLines[restLines.length - 1]!.lh / 2;
  const rax = tf.x * W;
  const rx = align === "left" ? rax : align === "right" ? rax - rw : rax - rw / 2;
  const box: TextBox = { x: rx, y: rTop, w: rw, h: rBottom - rTop, ax: rax, ay: tf.y * H };

  const alpha = Math.max(0, Math.min(1, tf.opacity * st.opacity));
  if (alpha <= 0) return box;

  ctx.save();
  ctx.translate(ax, ay);
  ctx.rotate(((tf.rotation + st.rotation) * Math.PI) / 180);
  ctx.translate(-ax, -ay);
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.lineJoin = "round";

  const cursor = cursorGlyph(fam);
  // Per-line strings and widths. Typewriter lines always carry one cursor slot so width never changes.
  let remaining = st.visibleChars;
  let cursorLine = -1;
  const segs = lines.map((l, i) => {
    if (p.words) {
      const plan = planWords(clip.text, clip.duration);
      const idx = plan.words.map((_, j) => j).filter((j) => plan.chunkOf[j] === st.chunk);
      const parts = idx.map((j) => ({ text: plan.words[j]!, active: j === st.activeWord }));
      return { kind: "words" as const, parts };
    }
    if (p.cursor) {
      const chars = [...l.text];
      let vis = chars.length;
      if (cursorLine < 0 && (remaining < chars.length || i === lines.length - 1)) {
        vis = Math.min(remaining, chars.length);
        cursorLine = i;
      } else if (cursorLine >= 0) vis = 0;
      remaining = Math.max(0, remaining - chars.length);
      return { kind: "typed" as const, visible: chars.slice(0, vis).join(""), hidden: chars.slice(vis).join(""), hasCursor: cursorLine === i };
    }
    return { kind: "plain" as const, text: l.text };
  });

  const widthOf = (i: number) => {
    const l = lines[i]!;
    const g = segs[i]!;
    if (g.kind === "plain") return measure(ctx, g.text, fam, face.weight, l.size, tracking);
    if (g.kind === "typed") return measure(ctx, g.visible + cursor + g.hidden, fam, face.weight, l.size, tracking);
    const space = measure(ctx, " ", fam, face.weight, l.size, tracking);
    return g.parts.reduce((w, part, j) => w + measure(ctx, part.text, fam, face.weight, l.size * (part.active ? C.words.activeScale : 1), tracking) + (j > 0 ? space : 0), 0);
  };
  const widths = lines.map((_, i) => widthOf(i));
  const startX = (w: number) => (align === "left" ? ax : align === "right" ? ax - w : ax - w / 2);

  // Background pill around the whole block.
  if (s.backgroundEnabled && !p.lowerThird) {
    const bw = Math.max(...widths);
    const top = lines[0]!.cy - lines[0]!.lh / 2;
    const bottom = lines[lines.length - 1]!.cy + lines[lines.length - 1]!.lh / 2;
    const px = size * C.pill.padX;
    const py = size * C.pill.padY;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = s.background;
    ctx.beginPath();
    ctx.roundRect(startX(bw) - px, top - py, bw + px * 2, bottom - top + py * 2, size * C.pill.radius);
    ctx.fill();
  }

  // Lower third accent bar, grown from its centre.
  let barRight = -Infinity;
  if (p.lowerThird) {
    const top = lines[0]!.cy - lines[0]!.lh / 2;
    const bottom = lines[lines.length - 1]!.cy + lines[lines.length - 1]!.lh / 2;
    const bw = Math.max(1, C.lowerThird.barWidth * size);
    const bx = ax - C.lowerThird.barGap * size;
    const bh = (bottom - top) * st.bar;
    barRight = bx + bw;
    if (bh > 0) {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = "#DC2626";
      ctx.fillRect(bx, (top + bottom) / 2 - bh / 2, bw, bh);
    }
  }

  const strokeW = s.strokeEnabled ? s.strokeWidth * tf.scale * st.scale * k : 0;
  const draw = (text: string, x: number, y: number, sz: number, color: string, withStroke: boolean) => {
    ctx.font = fontCss(fam, face.weight, sz);
    ctx.letterSpacing = `${tracking * sz}px`;
    if (withStroke && strokeW > 0) {
      ctx.strokeStyle = s.stroke;
      ctx.lineWidth = strokeW * 2;
      ctx.strokeText(text, x, y);
    }
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  };

  lines.forEach((l, i) => {
    const g = segs[i]!;
    let x = startX(widths[i]!);
    let y = l.cy + baselineOffset(face, l.size);
    ctx.save();
    if (p.mask) {
      ctx.beginPath();
      ctx.rect(-1e5, l.cy - l.lh / 2, 2e5, l.lh);
      ctx.clip();
      y += st.slide * l.lh;
    }
    if (p.lowerThird) {
      ctx.beginPath();
      ctx.rect(barRight, -1e5, 2e5, 2e5);
      ctx.clip();
      x -= (1 - st.reveal) * C.lowerThird.slide * size;
    }

    const text = g.kind === "plain" ? g.text : g.kind === "typed" ? g.visible : g.parts.map((q) => q.text).join(" ");
    if (st.rgb > 0 && g.kind !== "words") {
      const off = st.rgb * size;
      ctx.globalAlpha = alpha * C.rgbAlpha;
      draw(text, x - off, y, l.size, C.rgbColors[0]!, false);
      draw(text, x + off, y, l.size, C.rgbColors[1]!, false);
    }
    ctx.globalAlpha = alpha;
    if (g.kind === "words") {
      const space = measure(ctx, " ", fam, face.weight, l.size, tracking);
      g.parts.forEach((part, j) => {
        if (j > 0) x += space;
        const sz = l.size * (part.active ? C.words.activeScale : 1);
        draw(part.text, x, y, sz, part.active ? (s.highlight ?? "#FACC15") : l.color, true);
        x += measure(ctx, part.text, fam, face.weight, sz, tracking);
      });
    } else {
      draw(text, x, y, l.size, l.color, true);
      if (g.kind === "typed" && g.hasCursor && st.cursorOn) {
        const cx = x + measure(ctx, g.visible, fam, face.weight, l.size, tracking);
        draw(cursor, cx, y, l.size, l.color, true);
      }
    }
    ctx.restore();
  });

  ctx.restore();
  ctx.letterSpacing = "0px";
  return box;
}
