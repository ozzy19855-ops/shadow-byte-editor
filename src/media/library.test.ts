import { describe, expect, it, vi } from "vitest";

vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined });
const { buildCredits, buildDescriptionCredits, defaultAudioTrack, licenseFromReceipt, licensedAssets } = await import("./library");
const { createMediaClip, createProject } = await import("../engine/factory");

const item = (over: Record<string, unknown> = {}) => ({
  provider: "freesound" as const,
  id: "7",
  title: "Riser",
  creator: "sfx",
  creatorUrl: "https://freesound.org/people/sfx/",
  durationSec: 3,
  license: "CC0 1.0",
  licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
  attributionRequired: false,
  attribution: null,
  sourceUrl: "https://freesound.org/s/7/",
  previewUrl: "x",
  downloadUrl: "x",
  fileExt: "mp3",
  waveformImage: null,
  platform: null,
  tags: [],
  ...over,
});

function project() {
  const p = createProject("Vlog 12");
  const a1 = p.tracks.find((t) => t.name === "A1")!;
  const cc0 = licenseFromReceipt({ item: item(), retrievedAt: "2026-12-10T06:00:00Z", sha256: "ab".repeat(32), bytes: 1, file: "f" });
  const by = licenseFromReceipt({
    item: item({ provider: "openverse", id: "m1", title: "Lofi Night", creator: "Beats", license: "CC BY 4.0", attributionRequired: true, attribution: '"Lofi Night" by Beats is licensed under CC BY 4.0.', platform: "jamendo" }),
    retrievedAt: "2026-12-10T06:00:00Z",
    sha256: "cd".repeat(32),
    bytes: 1,
    file: "g",
  });
  p.assets = {
    a: { id: "a", kind: "audio", name: "Riser", path: "a.mp3", proxyStatus: "none", license: cc0 },
    b: { id: "b", kind: "audio", name: "Lofi", path: "b.mp3", proxyStatus: "none", license: by },
    c: { id: "c", kind: "audio", name: "Unused", path: "c.mp3", proxyStatus: "none", license: cc0 },
  };
  const c1 = createMediaClip(a1.id, "a", "Riser", 0, 60);
  const c2 = createMediaClip(a1.id, "b", "Lofi", 60, 60);
  p.clips = { [c1.id]: c1, [c2.id]: c2 };
  return p;
}

describe("credits", () => {
  it("lists only assets used on the timeline", () => {
    expect(licensedAssets(project()).map((c) => c.name)).toEqual(["Lofi", "Riser"]);
  });

  it("writes a full receipt with hashes and platform", () => {
    const text = buildCredits(project(), new Date("2026-12-10"));
    expect(text).toContain("Audio licence receipts: Vlog 12");
    expect(text).toContain("via Openverse (jamendo)");
    expect(text).toContain("SHA-256:   " + "ab".repeat(32));
    expect(text).toContain("(no attribution required)");
  });

  it("description block credits CC BY works and summarizes CC0", () => {
    const d = buildDescriptionCredits(project());
    expect(d.split("\n")).toEqual(["Music & sound:", '"Lofi Night" by Beats is licensed under CC BY 4.0.', "Other audio: public domain (CC0) via Freesound."]);
  });
});

describe("default track roles", () => {
  it("sends SFX to A2 and music to A3 unless an audio track is selected", () => {
    const p = createProject();
    const id = (n: string) => p.tracks.find((t) => t.name === n)!.id;
    expect(defaultAudioTrack(p, "freesound", null)).toBe(id("A2"));
    expect(defaultAudioTrack(p, "openverse", null)).toBe(id("A3"));
    expect(defaultAudioTrack(p, "openverse", id("A1"))).toBe(id("A1"));
    expect(defaultAudioTrack(p, "openverse", id("V1"))).toBe(id("A3"));
  });
});
