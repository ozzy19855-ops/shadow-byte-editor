import { describe, expect, it } from "vitest";
import { createMediaClip, createProject } from "./factory";
import { addMediaClip, addTextClip, assetDuration, clipsOnTrack, pickTrackFor, deleteClips, moveClips, splitAt, trimClip, updateClip } from "./edit";
import { commit, emptyHistory, redo, undo, type History } from "./history";
import type { Command } from "./history";
import type { MediaClip, Project } from "./model";
import { snap, snapPoints } from "./snap";
import { framesToTimecode, timecodeToFrames } from "./time";

const fps60 = { num: 60, den: 1 };

function withVideo(durationSec = 10) {
  const p = createProject("Test");
  const v1 = p.tracks.find((t) => t.name === "V1")!;
  const asset = { id: "ast_1", kind: "video" as const, name: "a.mp4", path: "C:/a.mp4", proxyStatus: "none" as const, probe: { durationSec } };
  const clip = createMediaClip(v1.id, asset.id, "a.mp4", 0, 300);
  return { p: { ...p, assets: { [asset.id]: asset }, clips: { [clip.id]: clip } } as Project, v1, clip };
}

function apply(state: { p: Project; h: History }, cmd: Command | null) {
  expect(cmd).not.toBeNull();
  const r = commit(state.p, state.h, cmd!);
  state.p = r.project;
  state.h = r.history;
}

describe("timecode", () => {
  it("round-trips frames", () => {
    expect(framesToTimecode(14 * 60 + 22, fps60)).toBe("00:00:14:22");
    expect(timecodeToFrames("00:00:14:22", fps60)).toBe(862);
    expect(timecodeToFrames("1:00", fps60)).toBe(60);
    expect(timecodeToFrames("x", fps60)).toBeNull();
  });
  it("uses a rounded timebase for 29.97", () => {
    expect(framesToTimecode(30, { num: 30000, den: 1001 })).toBe("00:00:01:00");
  });
});

describe("split", () => {
  it("cuts a media clip and advances the source in-point", () => {
    const { p, v1, clip } = withVideo();
    const s = { p, h: emptyHistory() };
    apply(s, splitAt(s.p, 120));
    const parts = clipsOnTrack(s.p, v1.id) as MediaClip[];
    expect(parts.map((c) => [c.start, c.duration, c.sourceIn])).toEqual([
      [0, 120, 0],
      [120, 180, 120],
    ]);
    expect(parts[0]!.id).toBe(clip.id);
  });

  it("is a no-op on a clip edge", () => {
    const { p } = withVideo();
    expect(splitAt(p, 0)).toBeNull();
    expect(splitAt(p, 300)).toBeNull();
  });

  it("skips locked tracks", () => {
    const { p, v1 } = withVideo();
    const locked = { ...p, tracks: p.tracks.map((t) => (t.id === v1.id ? { ...t, locked: true } : t)) };
    expect(splitAt(locked, 100)).toBeNull();
  });
});

describe("undo / redo", () => {
  it("restores the exact previous state and replays", () => {
    const { p } = withVideo();
    const s = { p, h: emptyHistory() };
    apply(s, splitAt(s.p, 100));
    apply(s, splitAt(s.p, 200));
    expect(Object.keys(s.p.clips)).toHaveLength(3);
    let r = undo(s.p, s.h);
    r = undo(r.project, r.history);
    expect(r.project.clips).toEqual(p.clips);
    r = redo(r.project, r.history);
    r = redo(r.project, r.history);
    expect(Object.keys(r.project.clips)).toHaveLength(3);
  });

  it("coalesces rapid edits to the same field into one step", () => {
    const { p, clip } = withVideo();
    const s = { p, h: emptyHistory() };
    for (const v of [-1, -2, -3]) apply(s, updateClip<MediaClip>(s.p, clip.id, { volumeDb: v }));
    expect(s.h.past).toHaveLength(1);
    const r = undo(s.p, s.h);
    expect((r.project.clips[clip.id] as MediaClip).volumeDb).toBe(0);
  });

  it("a new edit clears the redo stack", () => {
    const { p } = withVideo();
    const s = { p, h: emptyHistory() };
    apply(s, splitAt(s.p, 100));
    const r = undo(s.p, s.h);
    s.p = r.project;
    s.h = r.history;
    expect(s.h.future).toHaveLength(1);
    apply(s, splitAt(s.p, 50));
    expect(s.h.future).toHaveLength(0);
  });
});

describe("delete", () => {
  it("ripple delete closes the gap only on the affected track", () => {
    const { p, v1 } = withVideo();
    const s = { p, h: emptyHistory() };
    apply(s, splitAt(s.p, 100));
    apply(s, splitAt(s.p, 200));
    const [a, b, c] = clipsOnTrack(s.p, v1.id);
    apply(s, deleteClips(s.p, [b!.id], true));
    const after = clipsOnTrack(s.p, v1.id);
    expect(after.map((x) => [x.id, x.start])).toEqual([
      [a!.id, 0],
      [c!.id, 100],
    ]);
  });

  it("lift leaves a gap", () => {
    const { p, v1 } = withVideo();
    const s = { p, h: emptyHistory() };
    apply(s, splitAt(s.p, 100));
    const [a, b] = clipsOnTrack(s.p, v1.id);
    apply(s, deleteClips(s.p, [a!.id], false));
    expect(clipsOnTrack(s.p, v1.id).map((x) => [x.id, x.start])).toEqual([[b!.id, 100]]);
  });
});

describe("move", () => {
  it("overwrites clips underneath and keeps the track gap-free of overlaps", () => {
    const { p, v1 } = withVideo();
    const s = { p, h: emptyHistory() };
    apply(s, splitAt(s.p, 100));
    apply(s, splitAt(s.p, 200));
    const [, , c] = clipsOnTrack(s.p, v1.id);
    apply(s, moveClips(s.p, [c!.id], -150, 0));
    const after = clipsOnTrack(s.p, v1.id);
    for (let i = 1; i < after.length; i++) expect(after[i]!.start).toBeGreaterThanOrEqual(after[i - 1]!.start + after[i - 1]!.duration);
    expect(after.find((x) => x.id === c!.id)!.start).toBe(50);
  });

  it("refuses to cross from video to audio tracks", () => {
    const { p, v1, clip } = withVideo();
    const s = { p, h: emptyHistory() };
    apply(s, moveClips(s.p, [clip.id], 10, 1));
    expect(s.p.clips[clip.id]!.trackId).toBe(v1.id);
    expect(s.p.clips[clip.id]!.start).toBe(10);
  });

  it("clamps at timeline zero", () => {
    const { p, clip } = withVideo();
    expect(moveClips(p, [clip.id], -50, 0)).toBeNull();
  });

  it("moves up a video track", () => {
    const { p, clip } = withVideo();
    const s = { p, h: emptyHistory() };
    apply(s, moveClips(s.p, [clip.id], 0, -1));
    expect(s.p.tracks.find((t) => t.id === s.p.clips[clip.id]!.trackId)!.name).toBe("V2");
  });
});

describe("trim", () => {
  it("cannot extend past the source media", () => {
    const { p, clip } = withVideo(10);
    const s = { p, h: emptyHistory() };
    apply(s, trimClip(s.p, clip.id, "end", 10_000));
    expect(s.p.clips[clip.id]!.duration).toBe(600);
  });

  it("start trim moves the source in-point and stops at frame 0 of the source", () => {
    const { p, clip } = withVideo();
    const s = { p, h: emptyHistory() };
    apply(s, moveClips(s.p, [clip.id], 100, 0));
    apply(s, trimClip(s.p, clip.id, "start", 140));
    let c = s.p.clips[clip.id] as MediaClip;
    expect([c.start, c.duration, c.sourceIn]).toEqual([140, 260, 40]);
    apply(s, trimClip(s.p, clip.id, "start", 0));
    c = s.p.clips[clip.id] as MediaClip;
    expect([c.start, c.sourceIn]).toEqual([100, 0]);
  });

  it("stops at the neighbouring clip", () => {
    const { p, v1 } = withVideo();
    const s = { p, h: emptyHistory() };
    apply(s, splitAt(s.p, 100));
    const [a, b] = clipsOnTrack(s.p, v1.id);
    apply(s, deleteClips(s.p, [b!.id], false));
    const { cmd } = addTextClip(s.p, v1.id, 200, "popOvershoot");
    apply(s, cmd);
    apply(s, trimClip(s.p, a!.id, "end", 500));
    expect(s.p.clips[a!.id]!.duration).toBe(200);
  });
});

describe("snap", () => {
  it("snaps to the closest point within the threshold", () => {
    const { p } = withVideo();
    const pts = snapPoints(p, new Set(), 450);
    expect(snap([296], pts, 5)).toEqual({ delta: 4, point: 300 });
    expect(snap([448, 600], pts, 5)).toEqual({ delta: 2, point: 450 });
    expect(snap([200], pts, 5)).toBeNull();
  });
});

describe("media placement", () => {
  const assets = {
    ast_a: { id: "ast_a", kind: "audio" as const, name: "music.mp3", path: "m.mp3", proxyStatus: "none" as const, probe: { durationSec: 4 } },
    ast_i: { id: "ast_i", kind: "image" as const, name: "logo.png", path: "l.png", proxyStatus: "none" as const, probe: { durationSec: 0, width: 512, height: 512 } },
  };

  it("routes audio to audio tracks and refuses video tracks", () => {
    const { p, v1 } = withVideo();
    const q = { ...p, assets: { ...p.assets, ...assets } };
    expect(addMediaClip(q, "ast_a", v1.id, 0).cmd).toBeNull();
    const t = pickTrackFor(q, assets.ast_a, 0)!;
    expect(t.name).toBe("A1");
    const { cmd, clipId } = addMediaClip(q, "ast_a", t.id, 30);
    const s = { p: q, h: emptyHistory() };
    apply(s, cmd);
    expect(s.p.clips[clipId]).toMatchObject({ start: 30, duration: 240, sourceIn: 0 });
  });

  it("places stills for five seconds and prefers a free video track", () => {
    const { p } = withVideo();
    const q = { ...p, assets: { ...p.assets, ...assets } };
    expect(assetDuration(q, assets.ast_i)).toBe(300);
    expect(pickTrackFor(q, assets.ast_i, 0)!.name).toBe("V2");
    expect(pickTrackFor(q, assets.ast_i, 400)!.name).toBe("V1");
  });

  it("overwrites what is underneath", () => {
    const { p, v1, clip } = withVideo();
    const q = { ...p, assets: { ...p.assets, ...assets } };
    const s = { p: q, h: emptyHistory() };
    apply(s, addMediaClip(s.p, "ast_i", v1.id, 100).cmd);
    expect(s.p.clips[clip.id]!.duration).toBe(100);
  });
});
