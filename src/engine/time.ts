import type { Rational } from "./model";

export const fpsValue = (fps: Rational) => fps.num / fps.den;

/** Nominal integer rate used for the frames field of a timecode (non-drop). */
export const timebase = (fps: Rational) => Math.round(fpsValue(fps));

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

export function framesToTimecode(frame: number, fps: Rational): string {
  const tb = timebase(fps);
  const sign = frame < 0 ? "-" : "";
  let f = Math.abs(Math.round(frame));
  const ff = f % tb;
  f = Math.floor(f / tb);
  const ss = f % 60;
  f = Math.floor(f / 60);
  const mm = f % 60;
  const hh = Math.floor(f / 60);
  return `${sign}${pad(hh)}:${pad(mm)}:${pad(ss)}:${pad(ff)}`;
}

/** Parses HH:MM:SS:FF (or shorter right-aligned forms like SS:FF). */
export function timecodeToFrames(tc: string, fps: Rational): number | null {
  const parts = tc.trim().split(/[:;.]/).map((p) => p.trim());
  if (parts.length === 0 || parts.length > 4 || parts.some((p) => !/^\d+$/.test(p))) return null;
  const nums = parts.map(Number);
  while (nums.length < 4) nums.unshift(0);
  const [hh, mm, ss, ff] = nums as [number, number, number, number];
  const tb = timebase(fps);
  return ((hh * 60 + mm) * 60 + ss) * tb + ff;
}

export const secondsToFrames = (sec: number, fps: Rational) => Math.round(sec * fpsValue(fps));
export const framesToSeconds = (frames: number, fps: Rational) => frames / fpsValue(fps);
export const msToFrames = (ms: number, fps: Rational) => Math.max(1, Math.round((ms / 1000) * fpsValue(fps)));
