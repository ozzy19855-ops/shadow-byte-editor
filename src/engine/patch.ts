import type { Clip, Id, Marker, Project, ProjectSettings, Track } from "./model";

/** An invertible change set. `null` means "entity does not exist". */
export interface Patch {
  clips: Array<{ id: Id; before: Clip | null; after: Clip | null }>;
  tracks: Array<{ id: Id; before: Track; after: Track }>;
  markers: Array<{ id: Id; before: Marker | null; after: Marker | null }>;
  meta: { before: Partial<ProjectMeta>; after: Partial<ProjectMeta> } | null;
}

export interface ProjectMeta {
  title: string;
  settings: ProjectSettings;
}

export const isEmptyPatch = (p: Patch) =>
  p.clips.length === 0 && p.tracks.length === 0 && p.markers.length === 0 && p.meta === null;

/** Builds a patch by reference-comparing two project states. */
export function diffProjects(a: Project, b: Project): Patch {
  const clips: Patch["clips"] = [];
  for (const id in a.clips) {
    const before = a.clips[id]!;
    const after = b.clips[id] ?? null;
    if (before !== after) clips.push({ id, before, after });
  }
  for (const id in b.clips) {
    if (!(id in a.clips)) clips.push({ id, before: null, after: b.clips[id]! });
  }

  const tracks: Patch["tracks"] = [];
  if (a.tracks !== b.tracks) {
    const byId = new Map(b.tracks.map((t) => [t.id, t]));
    for (const t of a.tracks) {
      const nt = byId.get(t.id);
      if (nt && nt !== t) tracks.push({ id: t.id, before: t, after: nt });
    }
  }

  const markers: Patch["markers"] = [];
  if (a.markers !== b.markers) {
    const am = new Map(a.markers.map((m) => [m.id, m]));
    const bm = new Map(b.markers.map((m) => [m.id, m]));
    for (const [id, m] of am) if (bm.get(id) !== m) markers.push({ id, before: m, after: bm.get(id) ?? null });
    for (const [id, m] of bm) if (!am.has(id)) markers.push({ id, before: null, after: m });
  }

  let meta: Patch["meta"] = null;
  const before: Partial<ProjectMeta> = {};
  const after: Partial<ProjectMeta> = {};
  if (a.title !== b.title) {
    before.title = a.title;
    after.title = b.title;
  }
  if (a.settings !== b.settings) {
    before.settings = a.settings;
    after.settings = b.settings;
  }
  if (Object.keys(before).length) meta = { before, after };

  return { clips, tracks, markers, meta };
}

export function applyPatch(p: Project, patch: Patch, direction: "forward" | "backward"): Project {
  const fwd = direction === "forward";
  let clips = p.clips;
  if (patch.clips.length) {
    clips = { ...p.clips };
    for (const e of patch.clips) {
      const v = fwd ? e.after : e.before;
      if (v) clips[e.id] = v;
      else delete clips[e.id];
    }
  }
  let tracks = p.tracks;
  if (patch.tracks.length) {
    const m = new Map(patch.tracks.map((e) => [e.id, fwd ? e.after : e.before]));
    tracks = p.tracks.map((t) => m.get(t.id) ?? t);
  }
  let markers = p.markers;
  if (patch.markers.length) {
    const m = new Map(markers.map((x) => [x.id, x]));
    for (const e of patch.markers) {
      const v = fwd ? e.after : e.before;
      if (v) m.set(e.id, v);
      else m.delete(e.id);
    }
    markers = [...m.values()].sort((x, y) => x.frame - y.frame);
  }
  const meta = patch.meta ? (fwd ? patch.meta.after : patch.meta.before) : {};
  return { ...p, ...meta, clips, tracks, markers };
}

/** Folds `next` into `prev`, keeping the earliest before and latest after. */
export function mergePatches(prev: Patch, next: Patch): Patch {
  const mergeList = <T extends { id: Id; before: unknown; after: unknown }>(a: T[], b: T[]): T[] => {
    const out = new Map<Id, T>();
    for (const e of a) out.set(e.id, e);
    for (const e of b) {
      const existing = out.get(e.id);
      out.set(e.id, existing ? { ...e, before: existing.before } : e);
    }
    return [...out.values()].filter((e) => e.before !== e.after);
  };
  let meta: Patch["meta"] = prev.meta;
  if (next.meta) {
    meta = {
      before: { ...next.meta.before, ...(prev.meta?.before ?? {}) },
      after: { ...(prev.meta?.after ?? {}), ...next.meta.after },
    };
  }
  return {
    clips: mergeList(prev.clips, next.clips),
    tracks: mergeList(prev.tracks, next.tracks),
    markers: mergeList(prev.markers, next.markers),
    meta,
  };
}
