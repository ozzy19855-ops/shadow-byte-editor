import { projectEnd } from "../engine/edit";
import { fpsValue } from "../engine/time";
import { editor, useEditor } from "./store";

let raf = 0;
let last = 0;
let position = 0;

function tick(now: number) {
  const s = editor();
  if (!s.playing) return;
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const end = projectEnd(s.project);
  position += dt * fpsValue(s.project.settings.fps) * s.rate;

  if (s.rate > 0 && position >= end) {
    if (s.loop && end > 0) position = 0;
    else {
      s.set({ playing: false, playhead: end, rate: 1 });
      return;
    }
  } else if (s.rate < 0 && position <= 0) {
    if (s.loop && end > 0) position = end - 1;
    else {
      s.set({ playing: false, playhead: 0, rate: 1 });
      return;
    }
  }
  const frame = Math.floor(position);
  if (frame !== s.playhead) s.set({ playhead: frame });
  raf = requestAnimationFrame(tick);
}

/** Starts the transport loop whenever `playing` flips on. */
export function installPlayback() {
  return useEditor.subscribe((s, prev) => {
    if (s.playing && !prev.playing) {
      const end = projectEnd(s.project);
      if (end === 0) {
        s.set({ playing: false });
        return;
      }
      position = s.rate > 0 && s.playhead >= end ? 0 : s.playhead;
      last = performance.now();
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(tick);
    } else if (!s.playing && prev.playing) {
      cancelAnimationFrame(raf);
    } else if (s.playing && s.playhead !== prev.playhead && Math.abs(s.playhead - Math.floor(position)) > 1) {
      // An external seek while playing.
      position = s.playhead;
    }
  });
}

export const togglePlay = () => {
  const s = editor();
  s.set({ playing: !s.playing, rate: 1 });
};

/** J/K/L shuttle: repeated presses double the speed up to 8x. */
export function shuttle(dir: -1 | 0 | 1) {
  const s = editor();
  if (dir === 0) return s.set({ playing: false, rate: 1 });
  const sameDir = s.playing && Math.sign(s.rate) === dir;
  const rate = sameDir ? Math.max(-8, Math.min(8, s.rate * 2)) : dir;
  s.set({ rate, playing: true });
}
