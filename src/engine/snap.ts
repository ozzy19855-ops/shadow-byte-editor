import { clipEnd, type Id, type Project } from "./model";

export function snapPoints(p: Project, exclude: ReadonlySet<Id>, playhead: number | null): number[] {
  const pts = new Set<number>([0]);
  for (const c of Object.values(p.clips)) {
    if (exclude.has(c.id)) continue;
    pts.add(c.start);
    pts.add(clipEnd(c));
  }
  for (const m of p.markers) pts.add(m.frame);
  if (playhead !== null) pts.add(playhead);
  return [...pts].sort((a, b) => a - b);
}

function nearest(sorted: readonly number[], x: number): number | undefined {
  let lo = 0;
  let hi = sorted.length - 1;
  if (hi < 0) return undefined;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  const a = sorted[lo]!;
  const b = lo > 0 ? sorted[lo - 1]! : a;
  return Math.abs(a - x) <= Math.abs(b - x) ? a : b;
}

/**
 * Finds the smallest correction that lands any of `edges` on a snap point.
 * Returns the delta to add, and the point that was hit.
 */
export function snap(edges: readonly number[], points: readonly number[], threshold: number): { delta: number; point: number } | null {
  let best: { delta: number; point: number } | null = null;
  for (const e of edges) {
    const n = nearest(points, e);
    if (n === undefined) continue;
    const delta = n - e;
    if (Math.abs(delta) <= threshold && (!best || Math.abs(delta) < Math.abs(best.delta))) best = { delta, point: n };
  }
  return best;
}
