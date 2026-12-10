import { create } from "zustand";
import { createProject } from "../engine/factory";
import { commit, emptyHistory, redo as redoH, undo as undoH, type Command, type History } from "../engine/history";
import type { Id, MediaAsset, MediaKind, Project } from "../engine/model";
import type { LibraryItem } from "../ipc";
import { applyPatch } from "../engine/patch";
import type { EncoderReport } from "../ipc";

export type Tool = "select" | "blade";
export type LeftTab = "media" | "audio" | "text" | "effects";

export const MIN_PX_PER_FRAME = 0.02;
export const MAX_PX_PER_FRAME = 24;

interface Gesture {
  base: Project;
  pending: Command | null;
}

export interface JobProgress {
  proxy?: number;
  waveform?: boolean;
  error?: string;
}

/** Something being dragged toward the timeline: a bin asset or a library result. */
export interface BinDrag {
  assetId?: Id;
  item?: LibraryItem;
  label: string;
  kind: MediaKind;
  durationSec: number;
  x: number;
  y: number;
}

export interface EditorState {
  project: Project;
  history: History;
  gesture: Gesture | null;
  /** Revision counter bumped on every committed project change, used for autosave. */
  revision: number;

  selection: Id[];
  selectedTrackId: Id | null;

  playhead: number;
  playing: boolean;
  rate: number;
  loop: boolean;

  tool: Tool;
  snapping: boolean;
  pxPerFrame: number;
  scrollX: number;
  snapGuide: number | null;

  leftTab: LeftTab;
  /** Preview from 640x360 proxies when available. Export always uses originals. */
  proxyPreview: boolean;
  savePath: string | null;
  savedRevision: number;
  savedAt: string | null;
  encoders: EncoderReport | null;
  flash: { text: string; at: number } | null;

  /** Transient per-asset job state (not saved). */
  jobs: Record<Id, JobProgress>;
  /** Assets whose original file is gone. */
  missing: Record<Id, true>;
  binDrag: BinDrag | null;
  selectedAssetId: Id | null;
  /** Library download progress (0..1) by item key. */
  downloads: Record<string, number>;
  exportOpen: boolean;

  dispatch: (cmd: Command | null) => void;
  undo: () => void;
  redo: () => void;
  beginGesture: () => void;
  previewGesture: (build: (base: Project) => Command | null) => void;
  endGesture: (keep: boolean) => void;

  loadProject: (p: Project, path: string | null) => void;
  setPlayhead: (frame: number) => void;
  select: (ids: Id[]) => void;
  set: (partial: Partial<EditorState>) => void;
  notify: (text: string) => void;
  /** Adds or patches assets outside undo history (imports and background job results). */
  patchAssets: (patches: Array<Partial<MediaAsset> & { id: Id }>) => void;
  /** Drops an unused asset from the bin (files on disk are untouched). */
  removeAsset: (id: Id) => void;
}

export const useEditor = create<EditorState>()((set, get) => ({
  project: createProject(),
  history: emptyHistory(),
  gesture: null,
  revision: 0,

  selection: [],
  selectedTrackId: null,

  playhead: 0,
  playing: false,
  rate: 1,
  loop: false,

  tool: "select",
  snapping: true,
  pxPerFrame: 2,
  scrollX: 0,
  snapGuide: null,

  leftTab: "text",
  proxyPreview: true,
  savePath: null,
  savedRevision: 0,
  savedAt: null,
  encoders: null,
  flash: null,

  jobs: {},
  missing: {},
  binDrag: null,
  selectedAssetId: null,
  downloads: {},
  exportOpen: false,

  dispatch: (cmd) => {
    if (!cmd) return;
    const s = get();
    const r = commit(s.project, s.history, cmd);
    if (r.project === s.project) return;
    set({ project: r.project, history: r.history, revision: s.revision + 1, selection: s.selection.filter((id) => id in r.project.clips) });
  },

  undo: () => {
    const s = get();
    if (s.gesture) return;
    const r = undoH(s.project, s.history);
    if (!r.label) return;
    set({ project: r.project, history: r.history, revision: s.revision + 1, selection: s.selection.filter((id) => id in r.project.clips) });
    get().notify(`Undo ${r.label}`);
  },

  redo: () => {
    const s = get();
    if (s.gesture) return;
    const r = redoH(s.project, s.history);
    if (!r.label) return;
    set({ project: r.project, history: r.history, revision: s.revision + 1, selection: s.selection.filter((id) => id in r.project.clips) });
    get().notify(`Redo ${r.label}`);
  },

  beginGesture: () => set({ gesture: { base: get().project, pending: null } }),

  previewGesture: (build) => {
    const g = get().gesture;
    if (!g) return;
    const cmd = build(g.base);
    set({ gesture: { ...g, pending: cmd }, project: cmd ? applyPatch(g.base, cmd.patch, "forward") : g.base });
  },

  endGesture: (keep) => {
    const s = get();
    const g = s.gesture;
    if (!g) return;
    if (keep && g.pending) {
      const r = commit(g.base, s.history, g.pending);
      set({ gesture: null, project: r.project, history: r.history, revision: s.revision + 1, snapGuide: null });
    } else {
      set({ gesture: null, project: g.base, snapGuide: null });
    }
  },

  loadProject: (p, path) =>
    set({
      project: p,
      history: emptyHistory(),
      gesture: null,
      revision: 0,
      savedRevision: 0,
      savePath: path,
      savedAt: p.updatedAt,
      selection: [],
      selectedTrackId: null,
      selectedAssetId: null,
      jobs: {},
      missing: {},
      playhead: 0,
      playing: false,
      scrollX: 0,
    }),

  setPlayhead: (frame) => set({ playhead: Math.max(0, Math.round(frame)) }),
  select: (ids) => set({ selection: ids }),
  set: (partial) => set(partial),
  notify: (text) => set({ flash: { text, at: performance.now() } }),

  removeAsset: (id) => {
    const s = get();
    if (Object.values(s.project.clips).some((c) => c.type === "media" && c.assetId === id)) return;
    const strip = (p: Project): Project => {
      const assets = { ...p.assets };
      delete assets[id];
      return { ...p, assets };
    };
    set({ project: strip(s.project), revision: s.revision + 1, selectedAssetId: s.selectedAssetId === id ? null : s.selectedAssetId });
  },

  patchAssets: (patches) => {
    if (!patches.length) return;
    const apply = (p: Project): Project => {
      const assets = { ...p.assets };
      for (const patch of patches) {
        const prev = assets[patch.id];
        assets[patch.id] = (prev ? { ...prev, ...patch } : patch) as MediaAsset;
      }
      return { ...p, assets };
    };
    const s = get();
    set({
      project: apply(s.project),
      gesture: s.gesture ? { ...s.gesture, base: apply(s.gesture.base) } : null,
      revision: s.revision + 1,
    });
  },
}));

export const editor = () => useEditor.getState();
