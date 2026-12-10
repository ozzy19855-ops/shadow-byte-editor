import { describe, expect, it } from "vitest";
import { createMediaClip, createProject, createTextClip } from "./factory";
import { addTransitionNear, clearKeyframes, detachAudio, removeKeyframes, setClipSpeed, setKeyframes, setTransition } from "./edit";
import { commit, emptyHistory, undo } from "./history";
import type { Command } from "./history";
import type { MediaClip, Project, TextClip } from "./model";
import { cutInto, mixAt, renderWindow } from "./transitions";

function base() {
  const p = createProject("T");
  const v1 = p.tracks.find((t) => t.name === "V1")!;
  p.assets = { a: { id: "a", kind: "video", name: "a.mp4", path: "a", proxyStatus: "none", probe: { durationSec: 20, audioCodec: "aac" } } };
  const a = createMediaClip(v1.id, "a", "A", 0, 120);
  const b = createMediaClip(v1.id, "a", "B", 120, 120);
  b.sourceIn = 300;
  p.clips = { [a.id]: a, [b.id]: b };
  return { p, a, b, v1 };
}

const run = (p: Project, cmd: Command | null) => {
  expect(cmd).not.toBeNull();
  return commit(p, emptyHistory(), cmd!).project;
};

describe("transitions", () => {
  it("crossfade extends both clips around the cut and ramps linearly", () => {
    const { p, a, b } = base();
    const q = run(p, setTransition(p, b.id, { kind: "crossfade", duration: 20 }));
    const B = q.clips[b.id] as MediaClip;
    const A = q.clips[a.id] as MediaClip;
    expect(cutInto(q, B)).toEqual({ kind: "crossfade", duration: 20, pre: 10, post: 10, hasPrev: true });
    expect(renderWindow(q, B)).toEqual({ from: 110, to: 240 });
    expect(renderWindow(q, A)).toEqual({ from: 0, to: 130 });
    expect(mixAt(q, B, 110).alpha).toBe(0);
    expect(mixAt(q, B, 120).alpha).toBeCloseTo(0.5);
    expect(mixAt(q, B, 129).alpha).toBeCloseTo(19 / 20);
    expect(mixAt(q, B, 130).alpha).toBe(1);
    expect(mixAt(q, A, 119).gain + mixAt(q, B, 119).gain).toBeCloseTo(1);
    expect(mixAt(q, A, 50)).toMatchObject({ alpha: 1, dip: 0, gain: 1 });
  });

  it("dip to black darkens out of A and back into B", () => {
    const { p, a, b } = base();
    const q = run(p, setTransition(p, b.id, { kind: "dipBlack", duration: 30 }));
    const A = q.clips[a.id] as MediaClip;
    const B = q.clips[b.id] as MediaClip;
    expect(renderWindow(q, B)).toEqual({ from: 120, to: 240 });
    expect(mixAt(q, A, 119).dip).toBeCloseTo(14 / 15);
    expect(mixAt(q, A, 105).dip).toBe(0);
    expect(mixAt(q, B, 120).dip).toBe(1);
    expect(mixAt(q, B, 135).dip).toBe(0);
    expect(mixAt(q, B, 120).dipColor).toBe("#000000");
  });

  it("without a neighbour it fades the clip in over the whole duration", () => {
    const { p, a } = base();
    const q = run(p, setTransition(p, a.id, { kind: "dipWhite", duration: 10 }));
    const c = cutInto(q, q.clips[a.id] as MediaClip)!;
    expect(c).toMatchObject({ hasPrev: false, pre: 0, post: 10 });
    expect(mixAt(q, q.clips[a.id] as MediaClip, 0)).toMatchObject({ dipColor: "#FFFFFF" });
  });

  it("clamps to the shorter clip and adds via the nearest cut", () => {
    const { p, b } = base();
    const q = run(p, addTransitionNear(p, 125, [], { kind: "crossfade", duration: 999 }, 30));
    expect(cutInto(q, q.clips[b.id] as MediaClip)!.duration).toBe(120);
    expect(addTransitionNear(p, 60, [], { kind: "crossfade", duration: 10 }, 30)).toBeNull();
  });
});

describe("speed", () => {
  it("halves duration at 2x and clamps against the next clip", () => {
    const { p, a, b } = base();
    let q = run(p, setClipSpeed(p, a.id, 2));
    expect(q.clips[a.id]).toMatchObject({ speed: 2, duration: 60 });
    q = run(q, setClipSpeed(q, a.id, 0.5));
    expect(q.clips[a.id]!.duration).toBe(120);
    expect(q.clips[b.id]!.start).toBe(120);
  });
});

describe("detach audio", () => {
  it("copies audio to a free audio track and mutes the source; undo restores", () => {
    const { p, a } = base();
    const { cmd, clipId } = detachAudio(p, a.id);
    const r = commit(p, emptyHistory(), cmd!);
    const copy = r.project.clips[clipId] as MediaClip;
    expect(r.project.tracks.find((t) => t.id === copy.trackId)!.name).toBe("A1");
    expect([copy.start, copy.duration, copy.sourceIn]).toEqual([0, 120, 0]);
    expect((r.project.clips[a.id] as MediaClip).audioMuted).toBe(true);
    expect(detachAudio(r.project, a.id).cmd).toBeNull();
    const u = undo(r.project, r.history);
    expect(u.project.clips[clipId]).toBeUndefined();
    expect((u.project.clips[a.id] as MediaClip).audioMuted).toBeUndefined();
  });
});

describe("keyframes", () => {
  it("sets, replaces, removes and clears", () => {
    const p = createProject();
    const t = createTextClip(p, p.tracks[0]!.id, 0, "none", 100);
    p.clips = { [t.id]: t };
    let q = run(p, setKeyframes(p, t.id, 10, { x: 0.2, y: 0.3 }));
    q = run(q, setKeyframes(q, t.id, 10, { x: 0.25 }));
    q = run(q, setKeyframes(q, t.id, 50, { x: 0.8 }));
    let k = (q.clips[t.id] as TextClip).keyframes;
    expect(k.map((x) => [x.frame, x.property, x.value])).toEqual([
      [10, "y", 0.3],
      [10, "x", 0.25],
      [50, "x", 0.8],
    ]);
    q = run(q, removeKeyframes(q, t.id, 10, ["x"]));
    expect((q.clips[t.id] as TextClip).keyframes).toHaveLength(2);
    q = run(q, clearKeyframes(q, t.id, ["x", "y"], { x: 0.6, y: 0.4 }));
    k = (q.clips[t.id] as TextClip).keyframes;
    expect(k).toHaveLength(0);
    expect((q.clips[t.id] as TextClip).transform).toMatchObject({ x: 0.6, y: 0.4 });
  });
});
