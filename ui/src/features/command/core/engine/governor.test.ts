import { describe, expect, it } from "vitest";
import { Governor } from "./governor";

const run = (governor: Governor, seconds: number, frameMs: number, gpuMs: number | null) => {
  for (let ms = 0; ms < seconds * 1000; ms += frameMs) governor.sample(frameMs, 0, gpuMs);
};

describe("Governor", () => {
  it("leaves a chosen quality alone, however slow it is", () => {
    const governor = new Governor();
    governor.setQuality("high");
    run(governor, 5, 40, 30);
    expect(governor.level).toBe(1);
    expect(governor.renderScale).toBe(1);
  });

  it("rises to full detail when there is room", () => {
    const governor = new Governor();
    governor.setQuality("auto");
    run(governor, 12, 1000 / 144, 1.8);
    expect(governor.level).toBe(1);
  });

  it("backs off within seconds when something else needs the GPU, then recovers", () => {
    const governor = new Governor();
    governor.setQuality("auto");
    run(governor, 3, 30, 26);
    expect(governor.level).toBeLessThan(0.2);
    expect(governor.sparing).toBe(true);
    run(governor, 45, 1000 / 60, 2);
    expect(governor.level).toBeGreaterThan(0.7);
    expect(governor.sparing).toBe(false);
  });

  it("ignores a single slow frame", () => {
    const governor = new Governor();
    governor.setQuality("auto");
    run(governor, 12, 1000 / 144, 1.8);
    governor.sample(90, 0, 1.8);
    run(governor, 0.2, 1000 / 144, 1.8);
    expect(governor.level).toBe(1);
  });

  it("does not pump: near its limit it settles instead of swinging", () => {
    const governor = new Governor();
    governor.setQuality("auto");
    const seen: number[] = [];
    // A GPU that needs 6 ms for everything and a budget of 4.
    for (let i = 0; i < 144 * 40; i++) {
      governor.sample(1000 / 144, 0, 6 * governor.level);
      if (i > 144 * 20) seen.push(governor.level);
    }
    expect(Math.max(...seen) - Math.min(...seen)).toBeLessThan(0.1);
    expect(Math.min(...seen)).toBeGreaterThan(0.4);
  });
});
