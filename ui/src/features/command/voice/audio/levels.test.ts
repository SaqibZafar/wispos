import { describe, expect, it } from "vitest";
import { LevelMeter, loudness } from "./levels";

const analyser = (amplitude: number) => ({
  fftSize: 1_024,
  getFloatTimeDomainData: (samples: Float32Array) => { samples.fill(amplitude); },
}) as unknown as AnalyserNode;

describe("loudness", () => {
  it("maps speech levels to 0..1", () => {
    expect(loudness(0)).toBe(0);
    expect(loudness(0.001)).toBe(0);
    expect(loudness(0.0316)).toBeCloseTo(0.5, 1);
    expect(loudness(1)).toBe(1);
  });
});

describe("LevelMeter", () => {
  it("rises quickly, falls slowly, and rests at zero without a source", () => {
    const meter = new LevelMeter();
    for (let now = 16; now <= 112; now += 16) meter.read(analyser(0.3), now);
    const peak = meter.read(analyser(0.3), 113);
    expect(peak).toBeGreaterThan(0.9);
    const fallen = meter.read(null, 160);
    expect(fallen).toBeLessThan(peak);
    expect(fallen).toBeGreaterThan(0.6);
    expect(meter.read(null, 5_000)).toBeLessThan(0.001);
    expect(meter.read(null, 5_100)).toBe(0);
  });

  it("gives the same answer to a second reader in the same frame", () => {
    const meter = new LevelMeter();
    const first = meter.read(analyser(0.3), 100);
    expect(meter.read(analyser(0), 102)).toBe(first);
  });
});
