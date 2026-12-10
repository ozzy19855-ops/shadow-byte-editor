import { addText, deleteSelection, goTo, jumpEdit, marker, selectAll, splitAtPlayhead, stepFrames, zoomTo } from "./actions";
import { saveNow } from "./persistence";
import { shuttle, togglePlay } from "./playback";
import { editor } from "./store";
import { timebase } from "../engine/time";
import { addTransitionNear } from "../engine/edit";

const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));

export function installShortcuts() {
  const onKey = (e: KeyboardEvent) => {
    const s = editor();
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;

    // These work even while an input has focus.
    if (mod && key === "s") {
      e.preventDefault();
      void saveNow();
      return;
    }
    if (typing(e.target)) {
      if (key === "Escape") (e.target as HTMLElement).blur();
      return;
    }

    const second = timebase(s.project.settings.fps);
    const run: Record<string, (() => void) | undefined> = mod
      ? {
          z: () => (e.shiftKey ? s.redo() : s.undo()),
          y: () => s.redo(),
          b: splitAtPlayhead,
          a: selectAll,
          e: () => Object.keys(s.project.clips).length && s.set({ exportOpen: true, playing: false }),
          t: () => {
            const fps = s.project.settings.fps.num / s.project.settings.fps.den;
            const media = s.selection.filter((id) => s.project.clips[id]?.type === "media");
            const cmd = addTransitionNear(s.project, s.playhead, media, { kind: "crossfade", duration: Math.round(fps / 2) }, Math.round(fps));
            if (cmd) s.dispatch(cmd);
            else s.notify("No cut within 1 s of the playhead");
          },
        }
      : {
          " ": togglePlay,
          j: () => shuttle(-1),
          k: () => shuttle(0),
          l: () => shuttle(1),
          c: splitAtPlayhead,
          v: () => s.set({ tool: "select" }),
          b: () => s.set({ tool: "blade" }),
          s: () => {
            s.set({ snapping: !s.snapping });
            s.notify(`Snapping ${!s.snapping ? "on" : "off"}`);
          },
          m: marker,
          t: () => addText("fadeTrack"),
          Delete: () => deleteSelection(e.shiftKey),
          Backspace: () => deleteSelection(true),
          ArrowLeft: () => stepFrames(e.shiftKey ? -second : -1),
          ArrowRight: () => stepFrames(e.shiftKey ? second : 1),
          ",": () => stepFrames(-1),
          ".": () => stepFrames(1),
          ArrowUp: () => jumpEdit(-1),
          ArrowDown: () => jumpEdit(1),
          Home: () => goTo("start"),
          End: () => goTo("end"),
          "=": () => zoomTo(s.pxPerFrame * 1.5),
          "+": () => zoomTo(s.pxPerFrame * 1.5),
          "-": () => zoomTo(s.pxPerFrame / 1.5),
          Escape: () => s.select([]),
        };
    const fn = run[key];
    if (!fn) return;
    e.preventDefault();
    fn();
  };
  window.addEventListener("keydown", onKey);
  return () => window.removeEventListener("keydown", onKey);
}
