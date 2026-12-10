import { addTextClip, deleteClips, editPoints, pickVideoTrack, projectEnd, splitAt, toggleMarker } from "../engine/edit";
import type { TextPresetId } from "../engine/model";
import { fpsValue } from "../engine/time";
import { editor, MAX_PX_PER_FRAME, MIN_PX_PER_FRAME } from "./store";

export function splitAtPlayhead() {
  const s = editor();
  const cmd = splitAt(s.project, s.playhead, s.selection);
  if (cmd) s.dispatch(cmd);
}

export function deleteSelection(ripple: boolean) {
  const s = editor();
  if (!s.selection.length) return;
  s.dispatch(deleteClips(s.project, s.selection, ripple));
  s.select([]);
}

export function addText(preset: TextPresetId) {
  const s = editor();
  const fps = fpsValue(s.project.settings.fps);
  const track = pickVideoTrack(s.project, s.playhead, Math.round(fps * 3));
  if (!track) return s.notify("All video tracks are locked");
  const { cmd, clipId } = addTextClip(s.project, track.id, s.playhead, preset);
  s.dispatch(cmd);
  s.select([clipId]);
}

export function stepFrames(n: number) {
  const s = editor();
  s.set({ playing: false });
  s.setPlayhead(s.playhead + n);
}

export function jumpEdit(dir: -1 | 1) {
  const s = editor();
  const pts = editPoints(s.project);
  const next = dir > 0 ? pts.find((f) => f > s.playhead) : [...pts].reverse().find((f) => f < s.playhead);
  if (next !== undefined) s.set({ playing: false, playhead: next });
}

export function goTo(where: "start" | "end") {
  const s = editor();
  s.set({ playing: false, playhead: where === "start" ? 0 : projectEnd(s.project) });
}

export function marker() {
  const s = editor();
  s.dispatch(toggleMarker(s.project, s.playhead));
}

/** Zooms so the playhead stays at the same screen x. */
export function zoomTo(pxPerFrame: number, anchorFrame?: number) {
  const s = editor();
  const next = Math.min(MAX_PX_PER_FRAME, Math.max(MIN_PX_PER_FRAME, pxPerFrame));
  const anchor = anchorFrame ?? s.playhead;
  const screenX = anchor * s.pxPerFrame - s.scrollX;
  s.set({ pxPerFrame: next, scrollX: Math.max(0, anchor * next - screenX) });
}

export function zoomToFit(viewWidth: number) {
  const s = editor();
  const end = Math.max(projectEnd(s.project), Math.round(fpsValue(s.project.settings.fps) * 10));
  s.set({ pxPerFrame: Math.min(MAX_PX_PER_FRAME, Math.max(MIN_PX_PER_FRAME, (viewWidth - 40) / end)), scrollX: 0 });
}

export function selectAll() {
  const s = editor();
  s.select(Object.keys(s.project.clips));
}
