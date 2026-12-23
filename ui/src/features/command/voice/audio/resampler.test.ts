import { describe, expect, it } from "vitest";
import { StreamResampler } from "./resampler";

const tone = (frequency: number, rate: number, length: number) =>
  Float32Array.from({ length }, (_value, index) => Math.sin((2 * Math.PI * frequency * index) / rate));

function resample(input: Float32Array, step: number, pieces: readonly number[]): Float32Array {
  const resampler = new StreamResampler(step);
  const output = new Float32Array(Math.ceil(input.length / step) + 64);
  let written = 0;
  let at = 0;
  for (let index = 0; at < input.length; index += 1) {
    const size = pieces[index % pieces.length]!;
    resampler.push(input.slice(at, at + size));
    at += size;
    for (let count = -1; count !== 0; written += count) count = resampler.pull(output, written, 100);
  }
  resampler.flush();
  return output.slice(0, written + resampler.pull(output, written, output.length - written));
}

const loudness = (samples: Float32Array) => Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);

describe("StreamResampler", () => {
  it("keeps the length and the pitch of a microphone signal", () => {
    const output = resample(tone(440, 48_000, 48_000), 3, [128]);
    expect(Math.abs(output.length - 16_000)).toBeLessThanOrEqual(1);
    const expected = tone(440, 16_000, 16_000);
    for (let index = 100; index < 15_900; index += 97) expect(Math.abs(output[index]! - expected[index]!)).toBeLessThan(0.01);
  });

  it("gives the same samples however the stream is cut", () => {
    const input = tone(700, 24_000, 9_000);
    const whole = resample(input, 0.42, [9_000]);
    const cut = resample(input, 0.42, [512, 1, 733, 4_096]);
    expect(cut.length).toBe(whole.length);
    expect(Math.max(...whole.map((value, index) => Math.abs(value - cut[index]!)))).toBeLessThan(1e-5);
  });

  it("removes what the lower rate cannot carry instead of folding it back", () => {
    expect(loudness(resample(tone(11_000, 48_000, 24_000), 3, [128]))).toBeLessThan(0.01);
    expect(loudness(resample(tone(3_000, 48_000, 24_000), 3, [128]))).toBeGreaterThan(0.68);
  });

  it("reports what can be pulled", () => {
    const resampler = new StreamResampler(1.5);
    expect(resampler.available).toBe(0);
    resampler.push(new Float32Array(600));
    const { available } = resampler;
    expect(available).toBeGreaterThan(300);
    expect(resampler.pull(new Float32Array(1_000), 0, 1_000)).toBe(available);
    expect(resampler.available).toBe(0);
  });
});
