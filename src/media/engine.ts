// Preview playback. The transport clock in state/playback.ts is the master;
// one detached <video> element per nearby media clip is slaved to it, with
// drift correction while playing and exact seeks while paused or scrubbing.

import { clipEnd, type MediaAsset, type MediaClip, type Project, type Track } from "../engine/model";
import { fpsValue } from "../engine/time";
import { mediaUrl } from "../ipc";
import { mixAt, renderWindow } from "../engine/transitions";
import { editor, useEditor, type EditorState } from "../state/store";

const PRELOAD_SEC = 2;
const KEEP_BEHIND_SEC = 0.5;
const DRIFT_SEC = 0.15;
const START_GRACE_MS = 350;

interface Slot {
  clipId: string;
  el: HTMLVideoElement;
  src: string;
  failed: boolean;
  graceUntil: number;
  pendingSeek: number | null;
}

const slots = new Map<string, Slot>();
const pool: HTMLVideoElement[] = [];
const frameListeners = new Set<() => void>();

export const onMediaFrame = (fn: () => void) => {
  frameListeners.add(fn);
  return () => frameListeners.delete(fn);
};
const emitFrame = () => frameListeners.forEach((f) => f());

export const dbToGain = (db: number) => Math.pow(10, db / 20);

/** Which file the preview should decode for an asset. */
export function previewSource(a: MediaAsset, useProxy: boolean): string {
  if (a.kind === "video" && a.proxyStatus === "ready" && a.proxyPath && useProxy) return a.proxyPath;
  return a.path;
}

/** Source time in seconds for a clip at a timeline frame. */
export function sourceTime(c: MediaClip, frame: number, fps: number): number {
  return (c.sourceIn + (frame - c.start) * c.speed) / fps;
}

function acquire(): HTMLVideoElement {
  const el = pool.pop() ?? document.createElement("video");
  el.preload = "auto";
  el.playsInline = true;
  el.muted = true;
  el.disableRemotePlayback = true;
  return el;
}

function release(slot: Slot) {
  const el = slot.el;
  el.onseeked = el.onloadeddata = el.onerror = null;
  el.pause();
  el.removeAttribute("src");
  el.load();
  if (pool.length < 8) pool.push(el);
  slots.delete(slot.clipId);
}

function seek(slot: Slot, t: number) {
  if (slot.el.seeking) {
    slot.pendingSeek = t;
    return;
  }
  slot.el.currentTime = Math.max(0, t);
}

function makeSlot(clipId: string, src: string, t: number): Slot {
  const el = acquire();
  const slot: Slot = { clipId, el, src, failed: false, graceUntil: 0, pendingSeek: null };
  el.onseeked = () => {
    if (slot.pendingSeek !== null) {
      const next = slot.pendingSeek;
      slot.pendingSeek = null;
      el.currentTime = next;
    }
    emitFrame();
  };
  el.onloadeddata = () => emitFrame();
  el.onerror = () => {
    slot.failed = true;
    emitFrame();
  };
  el.src = mediaUrl(src);
  el.currentTime = Math.max(0, t);
  slots.set(clipId, slot);
  return slot;
}

function audibility(p: Project) {
  const anySolo = p.tracks.some((t) => t.solo);
  return (t: Track | undefined) => !!t && (anySolo ? t.solo : !t.muted);
}

function sync(s: EditorState) {
  const p = s.project;
  const fps = fpsValue(p.settings.fps);
  const frame = s.playhead;
  const playing = s.playing && s.rate > 0;
  const audible = audibility(p);
  const tracks = new Map(p.tracks.map((t) => [t.id, t]));
  const wanted = new Set<string>();
  const now = performance.now();

  for (const c of Object.values(p.clips)) {
    if (c.type !== "media") continue;
    const asset = p.assets[c.assetId];
    if (!asset || asset.kind === "image" || s.missing[asset.id]) continue;
    const win = renderWindow(p, c);
    const near = win.from - PRELOAD_SEC * fps <= frame && frame < win.to + KEEP_BEHIND_SEC * fps;
    if (!near) continue;
    wanted.add(c.id);

    const active = win.from <= frame && frame < win.to;
    const srcEnd = Math.max(0, (asset.probe?.durationSec ?? Infinity) - 1 / fps);
    const raw = sourceTime(c, Math.max(frame, win.from), fps);
    // Outside the source (crossfade handles past either end) the edge frame is held.
    const held = raw < 0 || raw > srcEnd;
    const t = Math.max(0, Math.min(srcEnd, raw));
    const src = previewSource(asset, s.proxyPreview);
    let slot = slots.get(c.id);
    if (slot && slot.src !== src) {
      // Proxy finished (or the toggle flipped): swap source, keep position.
      release(slot);
      slot = undefined;
    }
    slot ??= makeSlot(c.id, src, t);
    const el = slot.el;
    if (slot.failed) continue;

    const track = tracks.get(c.trackId);
    const fade = Math.min(1, c.fadeIn > 0 ? (frame - c.start) / c.fadeIn : 1, c.fadeOut > 0 ? (clipEnd(c) - frame) / c.fadeOut : 1);
    const gain = dbToGain(c.volumeDb + (track?.kind === "audio" ? track.gainDb : 0)) * Math.max(0, fade) * mixAt(p, c, frame).gain;
    el.volume = Math.min(1, Math.max(0, gain));
    el.muted = !active || !playing || !audible(track) || s.rate > 4 || !!c.audioMuted || held;

    if (active && playing && !held) {
      const rate = s.rate * c.speed;
      if (el.playbackRate !== rate) el.playbackRate = rate;
      if (el.paused) {
        seek(slot, t);
        slot.graceUntil = now + START_GRACE_MS;
        void el.play().catch(() => undefined);
      } else if (now > slot.graceUntil && Math.abs(el.currentTime - t) > DRIFT_SEC * Math.max(1, s.rate)) {
        seek(slot, t);
        slot.graceUntil = now + START_GRACE_MS;
      }
    } else {
      if (!el.paused) el.pause();
      if (Math.abs(el.currentTime - t) > 0.5 / fps) seek(slot, t);
    }
  }

  for (const slot of [...slots.values()]) if (!wanted.has(slot.clipId)) release(slot);
}

/** Decoded frame for a clip, if its element has one ready. */
export function videoFrame(clipId: string): HTMLVideoElement | null {
  const slot = slots.get(clipId);
  if (!slot || slot.failed) return null;
  return slot.el.readyState >= 2 && slot.el.videoWidth > 0 ? slot.el : null;
}

export const clipFailed = (clipId: string) => !!slots.get(clipId)?.failed;

export function installMediaEngine() {
  let queued = 0;
  const run = () => {
    queued = 0;
    sync(editor());
  };
  const unsub = useEditor.subscribe((s, p) => {
    if (s.playhead !== p.playhead || s.playing !== p.playing || s.rate !== p.rate || s.project !== p.project || s.proxyPreview !== p.proxyPreview || s.missing !== p.missing) {
      if (!queued) queued = requestAnimationFrame(run);
    }
  });
  run();
  return () => {
    unsub();
    cancelAnimationFrame(queued);
    for (const slot of [...slots.values()]) release(slot);
  };
}
