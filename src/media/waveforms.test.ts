import { describe, expect, it } from "vitest";
import { buildPyramid, peakBetween } from "./waveforms";

describe("peak pyramid", () => {
  const base = new Uint8Array(1000);
  base[537] = 200;
  base[10] = 51;
  const p = buildPyramid(base);

  it("finds a spike at every zoom level", () => {
    expect(peakBetween(p, 5.37, 5.38)).toBeCloseTo(200 / 255);
    expect(peakBetween(p, 5, 6)).toBeCloseTo(200 / 255);
    expect(peakBetween(p, 0, 10)).toBeCloseTo(200 / 255);
  });

  it("does not leak neighbours into a narrow range", () => {
    expect(peakBetween(p, 5.0, 5.3)).toBe(0);
    expect(peakBetween(p, 0, 1)).toBeCloseTo(0.2);
  });

  it("returns 0 past the end", () => {
    expect(peakBetween(p, 20, 21)).toBe(0);
  });
});
