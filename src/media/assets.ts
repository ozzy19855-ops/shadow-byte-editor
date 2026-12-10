import { addMediaClip, clipsOnTrack, pickTrackFor, trackAccepts } from "../engine/edit";
import { newId } from "../engine/factory";
import { clipEnd, type Id, type MediaAsset } from "../engine/model";
import { onFileDrop, onJobEvent, pickMediaFiles, probeMedia, registerAssets, type AssetStatus, type JobEvent } from "../ipc";
import { editor } from "../state/store";
import { resolveDrop, specOf } from "../ui/timeline/dropZone";

function applyStatuses(statuses: AssetStatus[]) {
  const s = editor();
  const missing = { ...s.missing };
  const jobs = { ...s.jobs };
  s.patchAssets(
    statuses.map((st) => {
      if (st.missing) missing[st.id] = true;
      else delete missing[st.id];
      if (st.proxyStatus === "pending") jobs[st.id] = { ...jobs[st.id], proxy: jobs[st.id]?.proxy ?? 0 };
      return {
        id: st.id,
        proxyStatus: st.proxyStatus,
        proxyPath: st.proxyPath ?? undefined,
        waveformPath: st.waveformPath ?? undefined,
        thumbnailPath: st.thumbnailPath ?? undefined,
      };
    }),
  );
  editor().set({ missing, jobs });
}

/** Re-grants file access and requeues missing cache files for every asset in the open project. */
export async function registerProjectAssets() {
  const assets = Object.values(editor().project.assets);
  if (!assets.length) return;
  try {
    applyStatuses(await registerAssets(assets));
  } catch (e) {
    editor().notify(`Media check failed: ${String(e)}`);
  }
}

export async function importPaths(paths: string[]): Promise<MediaAsset[]> {
  const s = editor();
  const known = new Map(Object.values(s.project.assets).map((a) => [a.path.toLowerCase(), a]));
  const fresh = [...new Set(paths)].filter((p) => !known.has(p.toLowerCase()));
  const reused = paths.map((p) => known.get(p.toLowerCase())).filter((a): a is MediaAsset => !!a);
  if (!fresh.length) return reused;

  s.notify(`Probing ${fresh.length} file${fresh.length > 1 ? "s" : ""}`);
  const results = await probeMedia(fresh);
  const assets: MediaAsset[] = [];
  const failed: string[] = [];
  for (const r of results) {
    if (!r.media) {
      failed.push(`${r.path.split(/[\\/]/).pop()}: ${r.error}`);
      continue;
    }
    assets.push({
      id: newId("ast_"),
      kind: r.media.kind,
      name: r.media.name,
      path: r.media.path,
      probe: r.media.probe,
      proxyStatus: "none",
      thumbnailPath: r.thumbnailPath ?? undefined,
    });
  }
  editor().patchAssets(assets);
  if (failed.length) editor().notify(failed.length === 1 ? `Skipped ${failed[0]}` : `Skipped ${failed.length} files`);
  else if (assets.length) editor().notify(`Imported ${assets.length} file${assets.length > 1 ? "s" : ""}`);
  applyStatuses(await registerAssets(assets));
  return [...reused, ...assets];
}

export async function importFromDialog() {
  const paths = await pickMediaFiles();
  if (paths.length) await importPaths(paths);
}

/** Drops an asset at the playhead on the best matching track. */
export function placeAsset(assetId: Id, at?: { trackId: Id; start: number }) {
  const s = editor();
  const asset = s.project.assets[assetId];
  if (!asset) return null;
  if (s.missing[assetId]) {
    s.notify("Media is offline");
    return null;
  }
  const track = at ? s.project.tracks.find((t) => t.id === at.trackId) : pickTrackFor(s.project, asset, s.playhead, s.selectedTrackId);
  if (!track) {
    s.notify(asset.kind === "audio" ? "No unlocked audio track" : "No unlocked video track");
    return null;
  }
  const { cmd, clipId } = addMediaClip(s.project, assetId, track.id, at?.start ?? s.playhead);
  if (!cmd) return null;
  s.dispatch(cmd);
  s.select([clipId]);
  return editor().project.clips[clipId] ?? null;
}

/** Places several assets back to back starting at a timeline drop point. */
function placeSequence(assets: MediaAsset[], clientX: number, clientY: number) {
  const first = assets[0];
  if (!first) return;
  const hit = resolveDrop(specOf(first), clientX, clientY);
  if (!hit) return;
  let start = hit.start;
  for (const a of assets) {
    const p = editor().project;
    const preferred = p.tracks.find((t) => t.id === hit.trackId);
    const track = preferred && trackAccepts(preferred, a) ? preferred : pickTrackFor(p, a, start);
    if (!track) continue;
    const clip = placeAsset(a.id, { trackId: track.id, start });
    if (clip) start = clipEnd(clip);
  }
}

function onJob(e: JobEvent) {
  const s = editor();
  const jobs = { ...s.jobs };
  const cur = { ...jobs[e.assetId] };
  if (e.job === "proxy") {
    if (e.state === "queued" || e.state === "running") cur.proxy = e.progress;
    else delete cur.proxy;
    if (e.state === "done" && e.path) s.patchAssets([{ id: e.assetId, proxyStatus: "ready", proxyPath: e.path }]);
    if (e.state === "failed") {
      cur.error = e.error ?? "proxy failed";
      s.patchAssets([{ id: e.assetId, proxyStatus: "failed" }]);
    }
    if (e.state === "queued" && s.project.assets[e.assetId]?.proxyStatus !== "pending") s.patchAssets([{ id: e.assetId, proxyStatus: "pending" }]);
  } else if (e.job === "waveform") {
    cur.waveform = e.state === "queued" || e.state === "running";
    if (e.state === "done" && e.path) s.patchAssets([{ id: e.assetId, waveformPath: e.path }]);
  } else if (e.job === "thumbnail" && e.state === "done" && e.path) {
    s.patchAssets([{ id: e.assetId, thumbnailPath: e.path }]);
  }
  jobs[e.assetId] = cur;
  editor().set({ jobs });
}

export function installMedia() {
  const offs: Array<() => void> = [];
  let disposed = false;
  const keep = (p: Promise<() => void>) =>
    p.then((off) => (disposed ? off() : offs.push(off))).catch(() => undefined);
  keep(onJobEvent(onJob));
  keep(
    onFileDrop(async (paths, x, y) => {
      const assets = await importPaths(paths);
      placeSequence(assets, x, y);
    }),
  );
  return () => {
    disposed = true;
    offs.forEach((f) => f());
  };
}

export const assetInUse = (assetId: Id) => Object.values(editor().project.clips).some((c) => c.type === "media" && c.assetId === assetId);
export const clipsFor = (trackId: Id) => clipsOnTrack(editor().project, trackId);

/** Points an asset at a new file (moved or renamed media) and rebuilds its caches. */
export async function relinkAsset(id: Id) {
  const s = editor();
  const asset = s.project.assets[id];
  if (!asset) return;
  const [path] = await pickMediaFiles();
  if (!path) return;
  const [r] = await probeMedia([path]);
  if (!r?.media) return editor().notify(`Relink failed: ${r?.error ?? "unreadable file"}`);
  if (r.media.kind !== asset.kind) return editor().notify(`Expected ${asset.kind}, got ${r.media.kind}`);
  const patch = { id, path: r.media.path, probe: r.media.probe, proxyStatus: "none" as const, proxyPath: undefined, waveformPath: undefined, thumbnailPath: r.thumbnailPath ?? undefined };
  editor().patchAssets([patch]);
  applyStatuses(await registerAssets([{ ...asset, ...patch }]));
  editor().notify(`Relinked ${asset.name}`);
}
