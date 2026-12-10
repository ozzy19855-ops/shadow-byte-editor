import { describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createProject, createTextClip } from "../engine/factory";
import type { Project, TextPresetId } from "../engine/model";
import { TEXT_PRESETS } from "./presets";

const FIXTURE = fileURLToPath(new URL("../../src-tauri/tests/fixtures/text_project.json", import.meta.url));
export const SPACING = 240;

/** One clip of every preset back to back on V1, used for canvas-vs-libass checks. */
export function parityProject(): Project {
  const p = createProject("Text Parity");
  p.id = "prj_textparity";
  p.createdAt = p.updatedAt = "2026-01-01T00:00:00.000Z";
  p.tracks = p.tracks.map((t, i) => ({ ...t, id: `trk_${i}` }));
  TEXT_PRESETS.forEach((preset, i) => {
    const c = createTextClip(p, "trk_2", i * SPACING, preset.id as TextPresetId, 180);
    c.id = `clp_${preset.id}`;
    if (preset.id === "fadeTrack") c.style.backgroundEnabled = true;
    if (preset.id === "popOvershoot") {
      c.text = "POP\nTWO LINES";
      c.style.strokeEnabled = true;
      c.style.strokeWidth = 5;
      c.style.stroke = "#DC2626";
    }
    p.clips[c.id] = c;
  });
  return p;
}

describe("parity project fixture", () => {
  it("is current", () => {
    const p = JSON.parse(JSON.stringify(parityProject()));
    if (process.env.WRITE_FIXTURE) writeFileSync(FIXTURE, JSON.stringify(p, null, 1) + "\n");
    expect(JSON.parse(readFileSync(FIXTURE, "utf8"))).toEqual(p);
  });
});
