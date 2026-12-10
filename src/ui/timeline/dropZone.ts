import type { Id, MediaKind } from "../../engine/model";

export interface DropHit {
  trackId: Id;
  start: number;
}

/** What is being dropped: enough to pick a compatible track and size the preview. */
export interface DropSpec {
  kind: MediaKind;
  durationSec: number;
}

type Resolver = (spec: DropSpec, clientX: number, clientY: number) => DropHit | null;

let resolver: Resolver | null = null;

/** The mounted timeline registers how screen points map to track + frame. */
export const setDropResolver = (r: Resolver | null) => {
  resolver = r;
};

export const resolveDrop: Resolver = (spec, x, y) => resolver?.(spec, x, y) ?? null;

export const specOf = (a: { kind: MediaKind; probe?: { durationSec: number } }): DropSpec => ({ kind: a.kind, durationSec: a.probe?.durationSec ?? 0 });
