import { clipEnd, type AspectPreset, type Easing, type KeyframeProperty, type MediaAsset, type MediaClip, type TextClip, type Transition, type Clip, type Id, type Marker, type Project, type ProjectSettings, type TextPresetId, type Track } from "./model";
import { diffProjects } from "./patch";
import type { Command } from "./history";
import { createMediaClip, createTextClip, newId } from "./factory";
import { secondsToFrames } from "./time";

/** Mutable working copy. Entities are replaced, never mutated in place. */
export class Draft {
  clips: Record<Id, Clip>;
  tracks: Track[];
  markers: Marker[];
  title: string;
  settings: ProjectSettings;

  constructor(readonly base: Project) {
    this.clips = { ...base.clips };
    this.tracks = base.tracks;
    this.markers = base.markers;
    this.title = base.title;
    this.settings = base.settings;
  }

  get(id: Id): Clip | undefined {
    return this.clips[id];
  }

  put(c: Clip) {
    this.clips[c.id] = c;
  }

  remove(id: Id) {
    delete this.clips[id];
  }

  update<T extends Clip>(c: T, patch: Partial<T>): T {
    const next = { ...c, ...patch } as T;
    this.clips[c.id] = next;
    return next;
  }

  track(id: Id): Track | undefined {
    return this.tracks.find((t) => t.id === id);
  }

  updateTrack(id: Id, patch: Partial<Track>) {
    this.tracks = this.tracks.map((t) => (t.id === id ? { ...t, ...patch } : t));
  }

  onTrack(trackId: Id): Clip[] {
    return Object.values(this.clips)
      .filter((c) => c.trackId === trackId)
      .sort((a, b) => a.start - b.start);
  }

  toProject(): Project {
    const b = this.base;
    const changedClips = Object.keys(this.clips).length !== Object.keys(b.clips).length || Object.keys(this.clips).some((k) => this.clips[k] !== b.clips[k]);
    return {
      ...b,
      title: this.title,
      settings: this.settings,
      clips: changedClips ? this.clips : b.clips,
      tracks: this.tracks,
      markers: this.markers,
    };
  }
}

export function edit(project: Project, label: string, fn: (d: Draft) => void, coalesceKey?: string): Command | null {
  const d = new Draft(project);
  fn(d);
  const patch = diffProjects(project, d.toProject());
  if (!patch.clips.length && !patch.tracks.length && !patch.markers.length && !patch.meta) return null;
  return { label, patch, coalesceKey, at: Date.now() };
}

// ---------------------------------------------------------------------------
// Queries

export const clipsOnTrack = (p: Project, trackId: Id) =>
  Object.values(p.clips)
    .filter((c) => c.trackId === trackId)
    .sort((a, b) => a.start - b.start);

export const projectEnd = (p: Project) => Object.values(p.clips).reduce((m, c) => Math.max(m, clipEnd(c)), 0);

export const trackIndex = (p: Project, id: Id) => p.tracks.findIndex((t) => t.id === id);

/** Length of the clip's source in timeline frames, or Infinity for stills and text. */
export function sourceLength(p: Project, c: Clip): number {
  if (c.type !== "media") return Infinity;
  const asset = p.assets[c.assetId];
  if (!asset || asset.kind === "image" || !asset.probe) return Infinity;
  return secondsToFrames(asset.probe.durationSec, p.settings.fps);
}

export function clipsAt(p: Project, frame: number): Clip[] {
  return Object.values(p.clips).filter((c) => c.start <= frame && frame < clipEnd(c));
}

// ---------------------------------------------------------------------------
// Primitive transforms (pure, return new clip objects)

/** Moves the head of a clip by `amount` frames (positive = later), keeping the tail fixed. */
function shiftHead<T extends Clip>(c: T, amount: number): T {
  if (c.type === "media") {
    return { ...c, start: c.start + amount, duration: c.duration - amount, sourceIn: Math.max(0, c.sourceIn + Math.round(amount * c.speed)) };
  }
  return {
    ...c,
    start: c.start + amount,
    duration: c.duration - amount,
    keyframes: c.keyframes.map((k) => ({ ...k, frame: k.frame - amount })),
  };
}

function splitPieces<T extends Clip>(c: T, frame: number): [T, T] {
  const left = { ...c, duration: frame - c.start } as T;
  const right = { ...shiftHead(c, frame - c.start), id: newId("clp_") } as T;
  if (left.type === "text" && right.type === "text") {
    left.animOut = 0;
    right.animIn = 0;
    right.keyframes = right.keyframes.map((k) => ({ ...k, id: newId("kf_") }));
  }
  return [left, right];
}

/** Clears [from, to) on a track, trimming or splitting anything that overlaps. */
export function carve(d: Draft, trackId: Id, from: number, to: number, exclude: ReadonlySet<Id> = new Set()) {
  if (to <= from) return;
  for (const c of d.onTrack(trackId)) {
    if (exclude.has(c.id)) continue;
    const cs = c.start;
    const ce = clipEnd(c);
    if (ce <= from || cs >= to) continue;
    if (cs >= from && ce <= to) {
      d.remove(c.id);
    } else if (cs < from && ce > to) {
      const [left, rest] = splitPieces(c, from);
      d.put(left);
      d.put(shiftHead(rest, to - from));
    } else if (cs < from) {
      d.put({ ...c, duration: from - cs });
    } else {
      d.put(shiftHead(c, to - cs));
    }
  }
}

// ---------------------------------------------------------------------------
// Commands

const editable = (d: Draft, c: Clip | undefined): c is Clip => !!c && !d.track(c.trackId)?.locked;

/** Razor cut at `frame`. Targets the selection when it crosses the frame, else every unlocked track. */
export function splitAt(p: Project, frame: number, selection: readonly Id[] = []): Command | null {
  return edit(p, "Split", (d) => {
    const crossing = (c: Clip | undefined): c is Clip => editable(d, c) && c.start < frame && frame < clipEnd(c);
    let targets = selection.map((id) => d.get(id)).filter(crossing);
    if (!targets.length) targets = Object.values(d.clips).filter(crossing);
    for (const c of targets) {
      const [l, r] = splitPieces(c, frame);
      d.put(l);
      d.put(r);
    }
  });
}

export function splitClip(p: Project, id: Id, frame: number): Command | null {
  return edit(p, "Split", (d) => {
    const c = d.get(id);
    if (!editable(d, c) || frame <= c.start || frame >= clipEnd(c)) return;
    const [l, r] = splitPieces(c, frame);
    d.put(l);
    d.put(r);
  });
}

/** Lift (leave a gap) or ripple delete (close the gap on each affected track). */
export function deleteClips(p: Project, ids: readonly Id[], ripple: boolean): Command | null {
  return edit(p, ripple ? "Ripple Delete" : "Delete", (d) => {
    const removed = ids.map((id) => d.get(id)).filter((c): c is Clip => editable(d, c));
    for (const c of removed) d.remove(c.id);
    if (!ripple) return;
    const byTrack = new Map<Id, Clip[]>();
    for (const c of removed) byTrack.set(c.trackId, [...(byTrack.get(c.trackId) ?? []), c]);
    for (const [trackId, gone] of byTrack) {
      for (const c of d.onTrack(trackId)) {
        const shift = gone.filter((g) => g.start < c.start).reduce((s, g) => s + g.duration, 0);
        if (shift) d.update(c, { start: c.start - shift });
      }
    }
  });
}

/**
 * Moves clips by a frame delta and a track-row delta. Overwrites whatever is
 * underneath at the destination, like an NLE overwrite edit.
 */
export function moveClips(p: Project, ids: readonly Id[], deltaFrames: number, trackDelta: number): Command | null {
  return edit(p, "Move", (d) => {
    const moving = ids.map((id) => d.get(id)).filter((c): c is Clip => editable(d, c));
    if (!moving.length) return;

    const destTrack = (c: Clip, delta: number): Track | undefined => {
      const src = d.tracks.findIndex((t) => t.id === c.trackId);
      const t = d.tracks[src + delta];
      const srcKind = d.tracks[src]?.kind;
      return t && t.kind === srcKind && !t.locked ? t : undefined;
    };
    const td = moving.every((c) => destTrack(c, trackDelta)) ? trackDelta : 0;
    const minStart = Math.min(...moving.map((c) => c.start));
    const delta = Math.max(deltaFrames, -minStart);
    if (delta === 0 && td === 0) return;

    const exclude = new Set(moving.map((c) => c.id));
    for (const c of moving) d.remove(c.id);
    for (const c of moving) {
      const t = destTrack(c, td)!;
      const moved = { ...c, trackId: t.id, start: c.start + delta };
      carve(d, t.id, moved.start, clipEnd(moved), exclude);
      d.put(moved);
    }
  });
}

/** Rolls one edge of a clip, clamped to neighbours and to the source media length. */
export function trimClip(p: Project, id: Id, edge: "start" | "end", targetFrame: number): Command | null {
  return edit(p, "Trim", (d) => {
    const c = d.get(id);
    if (!editable(d, c)) return;
    const siblings = d.onTrack(c.trackId).filter((s) => s.id !== c.id);
    const end = clipEnd(c);
    if (edge === "start") {
      const prevEnd = siblings.filter((s) => clipEnd(s) <= c.start).reduce((m, s) => Math.max(m, clipEnd(s)), 0);
      const sourceFloor = c.type === "media" && Number.isFinite(sourceLength(p, c)) ? c.start - Math.floor(c.sourceIn / c.speed) : -Infinity;
      const lo = Math.max(prevEnd, 0, sourceFloor);
      const next = Math.min(Math.max(Math.round(targetFrame), lo), end - 1);
      if (next !== c.start) d.put(shiftHead(c, next - c.start));
    } else {
      const nextStart = siblings.filter((s) => s.start >= end).reduce((m, s) => Math.min(m, s.start), Infinity);
      const srcLen = sourceLength(p, c);
      const sourceCeil = c.type === "media" && Number.isFinite(srcLen) ? c.start + Math.floor((srcLen - c.sourceIn) / c.speed) : Infinity;
      const hi = Math.min(nextStart, sourceCeil);
      const next = Math.max(Math.min(Math.round(targetFrame), hi), c.start + 1);
      if (next !== end) d.update(c, { duration: next - c.start });
    }
  });
}

export function addTextClip(p: Project, trackId: Id, start: number, preset: TextPresetId): { cmd: Command | null; clipId: Id } {
  const clip = createTextClip(p, trackId, start, preset);
  const cmd = edit(p, "Add Text", (d) => {
    if (d.track(trackId)?.locked) return;
    carve(d, trackId, clip.start, clipEnd(clip));
    d.put(clip);
  });
  return { cmd, clipId: clip.id };
}

/** First unlocked video track (top-down) with free space for the range, else the top unlocked one. */
export function pickVideoTrack(p: Project, start: number, duration: number): Track | undefined {
  const video = p.tracks.filter((t) => t.kind === "video" && !t.locked);
  const free = video.find((t) => clipsOnTrack(p, t.id).every((c) => clipEnd(c) <= start || c.start >= start + duration));
  return free ?? video[0];
}

export function updateClip<T extends Clip>(p: Project, id: Id, patch: Partial<T>, label = "Edit Clip"): Command | null {
  return edit(
    p,
    label,
    (d) => {
      const c = d.get(id) as T | undefined;
      if (!editable(d, c)) return;
      d.update(c, patch);
    },
    `clip:${id}:${Object.keys(patch).sort().join(",")}`,
  );
}

export function updateTrack(p: Project, id: Id, patch: Partial<Track>): Command | null {
  return edit(p, "Track", (d) => d.updateTrack(id, patch));
}

export function renameProject(p: Project, title: string): Command | null {
  return edit(p, "Rename Project", (d) => {
    d.title = title.trim() || p.title;
  });
}

export function toggleMarker(p: Project, frame: number): Command | null {
  return edit(p, "Marker", (d) => {
    const existing = d.markers.find((m) => m.frame === frame);
    d.markers = existing
      ? d.markers.filter((m) => m !== existing)
      : [...d.markers, { id: newId("mrk_"), frame, label: "", color: "#DC2626" }].sort((a, b) => a.frame - b.frame);
  });
}

export function setAspect(p: Project, aspect: AspectPreset): Command | null {
  return edit(p, "Aspect", (d) => {
    if (d.settings.aspect === aspect) return;
    const long = Math.max(d.settings.width, d.settings.height);
    const short = Math.min(d.settings.width, d.settings.height);
    d.settings = aspect === "16:9" ? { ...d.settings, aspect, width: long, height: short } : { ...d.settings, aspect, width: short, height: long };
  });
}

/** Frame rate can only change while the timeline is empty, since every position is stored in frames. */
export function setFrameRate(p: Project, num: number, den: number): Command | null {
  if (Object.keys(p.clips).length) return null;
  return edit(p, "Frame Rate", (d) => {
    d.settings = { ...d.settings, fps: { num, den } };
  });
}

/** Sorted unique cut points across all tracks, used for Up/Down edit navigation. */
export function editPoints(p: Project): number[] {
  const s = new Set<number>([0]);
  for (const c of Object.values(p.clips)) {
    s.add(c.start);
    s.add(clipEnd(c));
  }
  return [...s].sort((a, b) => a - b);
}

export const STILL_SECONDS = 5;

/** Timeline length an asset occupies when first placed. */
export function assetDuration(p: Project, a: MediaAsset): number {
  const sec = a.kind === "image" || !a.probe ? STILL_SECONDS : a.probe.durationSec;
  return Math.max(1, secondsToFrames(sec, p.settings.fps));
}

/** Audio goes on audio tracks; video and stills on video tracks. */
export const trackAccepts = (t: Track, a: MediaAsset) => (a.kind === "audio" ? t.kind === "audio" : t.kind === "video");

/** Preferred track if it fits, else the first unlocked compatible track with room, else the first compatible one. */
export function pickTrackFor(p: Project, a: MediaAsset, start: number, preferredId?: Id | null): Track | undefined {
  const ok = p.tracks.filter((t) => trackAccepts(t, a) && !t.locked);
  const preferred = ok.find((t) => t.id === preferredId);
  if (preferred) return preferred;
  const dur = assetDuration(p, a);
  // Bottom-most video track first (V1 is the main track); audio top-down.
  const order = a.kind === "audio" ? ok : [...ok].reverse();
  return order.find((t) => clipsOnTrack(p, t.id).every((c) => clipEnd(c) <= start || c.start >= start + dur)) ?? order[0];
}

/** Overwrite-edits an asset onto a track at `start`. */
export function addMediaClip(p: Project, assetId: Id, trackId: Id, start: number): { cmd: Command | null; clipId: Id } {
  const asset = p.assets[assetId];
  const track = p.tracks.find((t) => t.id === trackId);
  if (!asset || !track || track.locked || !trackAccepts(track, asset)) return { cmd: null, clipId: "" };
  const clip = createMediaClip(trackId, assetId, asset.name, Math.max(0, Math.round(start)), assetDuration(p, asset));
  const cmd = edit(p, "Add Clip", (d) => {
    carve(d, trackId, clip.start, clipEnd(clip));
    d.put(clip);
  });
  return { cmd, clipId: clip.id };
}

// ---------------------------------------------------------------------------
// Speed, audio detach, transitions, keyframes

/** Retimes a clip: the same source range plays faster/slower, clamped to the next clip and the source end. */
export function setClipSpeed(p: Project, id: Id, speed: number): Command | null {
  return edit(
    p,
    "Speed",
    (d) => {
      const c = d.get(id);
      if (!editable(d, c) || c.type !== "media") return;
      const sp = Math.max(0.1, Math.min(16, speed));
      const nextStart = d.onTrack(c.trackId).filter((x) => x.id !== c.id && x.start >= clipEnd(c)).reduce((m, x) => Math.min(m, x.start), Infinity);
      const src = sourceLength(p, c);
      let dur = Math.max(1, Math.round((c.duration * c.speed) / sp));
      dur = Math.min(dur, nextStart - c.start, Number.isFinite(src) ? Math.max(1, Math.floor((src - c.sourceIn) / sp)) : Infinity);
      d.update(c, { speed: sp, duration: dur });
    },
    `speed:${id}`,
  );
}

/** Copies a video clip's audio onto an audio track and silences the original. */
export function detachAudio(p: Project, id: Id): { cmd: Command | null; clipId: Id } {
  const c = p.clips[id];
  const asset = c?.type === "media" ? p.assets[c.assetId] : undefined;
  if (!c || c.type !== "media" || !asset || asset.kind !== "video" || !asset.probe?.audioCodec || c.audioMuted) return { cmd: null, clipId: "" };
  const audio = p.tracks.filter((t) => t.kind === "audio" && !t.locked);
  const track = audio.find((t) => clipsOnTrack(p, t.id).every((x) => clipEnd(x) <= c.start || x.start >= clipEnd(c))) ?? audio[0];
  if (!track) return { cmd: null, clipId: "" };
  const copy: MediaClip = { ...createMediaClip(track.id, c.assetId, c.name, c.start, c.duration), sourceIn: c.sourceIn, speed: c.speed, volumeDb: c.volumeDb, fadeIn: c.fadeIn, fadeOut: c.fadeOut };
  const cmd = edit(p, "Detach Audio", (d) => {
    carve(d, track.id, copy.start, clipEnd(copy));
    d.put(copy);
    d.update(c, { audioMuted: true });
  });
  return { cmd, clipId: copy.id };
}

export function setTransition(p: Project, id: Id, transition: Transition | undefined): Command | null {
  return edit(
    p,
    transition ? "Transition" : "Remove Transition",
    (d) => {
      const c = d.get(id);
      if (!editable(d, c) || c.type !== "media") return;
      const next = { ...c };
      if (transition) next.transitionIn = transition;
      else delete next.transitionIn;
      d.put(next);
    },
    `transition:${id}`,
  );
}

/** Ctrl+T: adds a transition to the selected clips, or to the cut nearest the playhead (within `reach` frames). */
export function addTransitionNear(p: Project, frame: number, selection: readonly Id[], t: Transition, reach: number): Command | null {
  return edit(p, "Add Transition", (d) => {
    const media = (c: Clip | undefined): c is MediaClip => editable(d, c) && c.type === "media";
    let targets = selection.map((id) => d.get(id)).filter(media);
    if (!targets.length) {
      const cuts = Object.values(d.clips).filter(media);
      const best = cuts.reduce((m, c) => Math.min(m, Math.abs(c.start - frame)), Infinity);
      if (best <= reach) targets = cuts.filter((c) => Math.abs(c.start - frame) === best);
    }
    for (const c of targets) d.put({ ...c, transitionIn: t });
  });
}

export const KEYFRAME_EASE: Easing = { type: "cubicBezier", x1: 0.42, y1: 0, x2: 0.58, y2: 1 };

/** Sets (or replaces) keyframes for several properties at one clip-local frame. */
export function setKeyframes(p: Project, id: Id, frame: number, values: Partial<Record<KeyframeProperty, number>>, coalesce = true): Command | null {
  return edit(
    p,
    "Keyframe",
    (d) => {
      const c = d.get(id);
      if (!editable(d, c) || c.type !== "text") return;
      const f = Math.max(0, Math.min(c.duration - 1, Math.round(frame)));
      const props = Object.keys(values) as KeyframeProperty[];
      const keep = c.keyframes.filter((k) => !(k.frame === f && props.includes(k.property)));
      const added = props.map((prop) => ({ id: newId("kf_"), frame: f, property: prop, value: values[prop]!, easing: KEYFRAME_EASE }));
      d.update<TextClip>(c, { keyframes: [...keep, ...added].sort((a, b) => a.frame - b.frame) });
    },
    coalesce ? `kf:${id}:${Object.keys(values).sort().join(",")}:${Math.round(frame)}` : undefined,
  );
}

export function removeKeyframes(p: Project, id: Id, frame: number, props: readonly KeyframeProperty[]): Command | null {
  return edit(p, "Remove Keyframe", (d) => {
    const c = d.get(id);
    if (!editable(d, c) || c.type !== "text") return;
    d.update<TextClip>(c, { keyframes: c.keyframes.filter((k) => !(k.frame === Math.round(frame) && props.includes(k.property))) });
  });
}

/** Removes every keyframe of the given properties, keeping the value at `frame` as the new static value. */
export function clearKeyframes(p: Project, id: Id, props: readonly KeyframeProperty[], valuesAtFrame: Partial<Record<KeyframeProperty, number>>): Command | null {
  return edit(p, "Clear Keyframes", (d) => {
    const c = d.get(id);
    if (!editable(d, c) || c.type !== "text") return;
    d.update<TextClip>(c, {
      keyframes: c.keyframes.filter((k) => !props.includes(k.property)),
      transform: { ...c.transform, ...valuesAtFrame },
    });
  });
}
