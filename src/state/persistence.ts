import { createProject } from "../engine/factory";
import { detectEncoders, listRecentProjects, loadProject, saveProject } from "../ipc";
import { editor, useEditor } from "./store";
import { registerProjectAssets } from "../media/assets";

const AUTOSAVE_MS = 1500;
let timer: ReturnType<typeof setTimeout> | undefined;
let inflight: Promise<void> | null = null;

export async function saveNow() {
  if (inflight) await inflight;
  const s = editor();
  if (s.gesture) return;
  const revision = s.revision;
  inflight = saveProject(s.project, s.savePath)
    .then((r) => {
      const cur = editor();
      cur.set({ savePath: r.path, savedAt: r.updatedAt, savedRevision: Math.max(cur.savedRevision, revision) });
    })
    .catch((e) => editor().notify(`Save failed: ${String(e)}`))
    .finally(() => {
      inflight = null;
    });
  await inflight;
}

export function installAutosave() {
  return useEditor.subscribe((s, prev) => {
    if (s.revision === prev.revision || s.revision === s.savedRevision) return;
    clearTimeout(timer);
    timer = setTimeout(saveNow, AUTOSAVE_MS);
  });
}

export async function boot() {
  const s = editor();
  detectEncoders()
    .then((r) => editor().set({ encoders: r }))
    .catch(() => undefined);
  try {
    const recent = await listRecentProjects();
    const first = recent[0];
    if (first) {
      s.loadProject(await loadProject(first.path), first.path);
      void registerProjectAssets();
      return;
    }
  } catch (e) {
    s.notify(`Could not open last project: ${String(e)}`);
  }
  s.loadProject(createProject(), null);
}

export function newProject() {
  editor().loadProject(createProject(), null);
}
