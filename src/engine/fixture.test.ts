import { describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createMediaClip, createProject, createTextClip } from "./factory";
import type { Project } from "./model";

const FIXTURE = fileURLToPath(new URL("../../src-tauri/tests/fixtures/project.sbeproj", import.meta.url));

/** Builds a project that touches every serialized field so the Rust mirror can be checked against it. */
export function sampleProject(): Project {
  const p = createProject("Fixture");
  p.id = "prj_fixture";
  p.createdAt = p.updatedAt = "2026-01-01T00:00:00.000Z";
  p.tracks = p.tracks.map((t, i) => ({ ...t, id: `trk_${i}` }));
  const text = createTextClip(p, "trk_0", 30, "popOvershoot");
  text.id = "clp_text";
  text.keyframes = [
    { id: "kf_1", frame: 0, property: "scale", value: 0.6, easing: { type: "cubicBezier", x1: 0.34, y1: 1.56, x2: 0.64, y2: 1 } },
    { id: "kf_2", frame: 11, property: "scale", value: 1, easing: { type: "hold" } },
    { id: "kf_3", frame: 12, property: "opacity", value: 1, easing: { type: "steps", count: 3 } },
    { id: "kf_4", frame: 20, property: "x", value: 0.5, easing: { type: "linear" } },
  ];
  const video = createMediaClip("trk_2", "ast_video", "clip.mp4", 0, 600);
  video.id = "clp_video";
  video.effects = { exposure: 0.5, contrast: 1.2, saturation: 0.8, vignette: 0.3, crop: { left: 0.1, top: 0, right: 0.05, bottom: 0.02 } };
  video.transitionIn = { kind: "dipBlack", duration: 30 };
  video.audioMuted = true;
  const music = createMediaClip("trk_3", "ast_music", "track.mp3", 0, 900);
  music.id = "clp_music";
  music.volumeDb = -12;
  music.fadeOut = 60;
  p.clips = { [text.id]: text, [video.id]: video, [music.id]: music };
  p.assets = {
    ast_video: {
      id: "ast_video",
      kind: "video",
      name: "clip.mp4",
      path: "C:\\Footage\\clip.mp4",
      proxyStatus: "ready",
      proxyPath: "C:\\cache\\proxies\\ast_video.mp4",
      waveformPath: "C:\\cache\\waveforms\\ast_video.peaks",
      thumbnailPath: "C:\\cache\\thumbnails\\ast_video.jpg",
      probe: { durationSec: 12.5, width: 3840, height: 2160, fps: { num: 60000, den: 1001 }, videoCodec: "hevc", audioCodec: "aac", sampleRate: 48000, channels: 2, bitRate: 80000000 },
    },
    ast_music: {
      id: "ast_music",
      kind: "audio",
      name: "track.mp3",
      path: "C:\\cache\\audio\\track.mp3",
      proxyStatus: "none",
      probe: { durationSec: 15 },
      license: {
        provider: "freesound",
        sourceId: "123456",
        sourceUrl: "https://freesound.org/s/123456/",
        title: "Whoosh",
        creator: "someone",
        creatorUrl: "https://freesound.org/people/someone/",
        license: "CC0 1.0",
        licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
        attributionRequired: false,
        attribution: "Whoosh by someone",
        platform: "freesound",
        retrievedAt: "2026-01-01T00:00:00.000Z",
        fileSha256: "00",
      },
    },
  };
  p.markers = [{ id: "mrk_1", frame: 120, label: "drop", color: "#DC2626" }];
  return p;
}

describe("project fixture", () => {
  it("matches the committed fixture used by the Rust round-trip test", () => {
    if (process.env.WRITE_FIXTURE) writeFileSync(FIXTURE, JSON.stringify(sampleProject(), null, 2) + "\n");
    const expected = JSON.parse(readFileSync(FIXTURE, "utf8"));
    expect(JSON.parse(JSON.stringify(sampleProject()))).toEqual(expected);
  });
});
