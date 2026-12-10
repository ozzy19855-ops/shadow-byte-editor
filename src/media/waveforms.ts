import { mediaUrl } from "../ipc";

/** Matches `PEAKS_PER_SEC` in src-tauri/src/media/cache.rs. */
export const PEAKS_PER_SEC = 100;
const FAN = 4;

/** Max-pooled pyramid: level k holds one peak per FAN^k base samples. */
export interface Peaks {
  levels: Uint8Array[];
}

const cache = new Map<string, Peaks | "loading" | "error">();
const listeners = new Set<() => void>();

export const onPeaksLoaded = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

export function buildPyramid(base: Uint8Array): Peaks {
  const levels = [base];
  let cur = base;
  while (cur.length > 1) {
    const next = new Uint8Array(Math.ceil(cur.length / FAN));
    for (let i = 0; i < next.length; i++) {
      let m = 0;
      const end = Math.min(cur.length, (i + 1) * FAN);
      for (let j = i * FAN; j < end; j++) if (cur[j]! > m) m = cur[j]!;
      next[i] = m;
    }
    levels.push(next);
    cur = next;
  }
  return { levels };
}

export function peaksFor(path: string | undefined): Peaks | null {
  if (!path) return null;
  const hit = cache.get(path);
  if (hit && typeof hit === "object") return hit;
  if (!hit) {
    cache.set(path, "loading");
    fetch(mediaUrl(path))
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
      .then((buf) => {
        cache.set(path, buildPyramid(new Uint8Array(buf)));
        listeners.forEach((f) => f());
      })
      .catch(() => cache.set(path, "error"));
  }
  return null;
}

/** Peak amplitude (0..1) over a source time range, in O(FAN) work. */
export function peakBetween(p: Peaks, fromSec: number, toSec: number): number {
  const base = p.levels[0]!;
  let a = Math.max(0, Math.floor(fromSec * PEAKS_PER_SEC));
  let b = Math.min(base.length, Math.ceil(toSec * PEAKS_PER_SEC));
  if (b <= a) b = a + 1;
  if (a >= base.length) return 0;
  let level = 0;
  while (level + 1 < p.levels.length && (b - a) / FAN >= FAN) {
    a = Math.floor(a / FAN);
    b = Math.ceil(b / FAN);
    level++;
  }
  const arr = p.levels[level]!;
  let m = 0;
  for (let i = a; i < Math.min(b, arr.length); i++) if (arr[i]! > m) m = arr[i]!;
  return m / 255;
}
