import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { WISPOS_MARK_LIGHT, WISPOS_MARK_PATHS, WISPOS_MARK_SMALL_PATHS, WISPOS_MARK_WAVE } from "./wispos-mark.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const numbers = (d: string) => (d.match(/-?\d*\.?\d+/g) ?? []).map(Number);

describe("the WispOS sign", () => {
  it("stays inside the light on its 24 unit field", () => {
    const { cx, cy, r } = WISPOS_MARK_LIGHT;
    expect([cx - r, cy - r, cx + r, cy + r]).toEqual([2, 2, 22, 22]);
    for (const d of [...WISPOS_MARK_PATHS, ...WISPOS_MARK_SMALL_PATHS]) {
      // The first pair is a corner on the rim, where the wave runs out of the light.
      const [x, y] = numbers(d);
      expect(Math.hypot(x! - cx, y! - cy)).toBeCloseTo(r, 1);
    }
  });

  it("has a wave that starts and ends outside the light, so that its ends never show in motion", () => {
    const points = numbers(WISPOS_MARK_WAVE.d);
    const reach = WISPOS_MARK_LIGHT.r + WISPOS_MARK_WAVE.width / 2;
    for (const [x, y] of [points.slice(0, 2), points.slice(-2)]) {
      expect(Math.hypot(x! - WISPOS_MARK_LIGHT.cx, y! - WISPOS_MARK_LIGHT.cy)).toBeGreaterThan(reach);
    }
  });

  it("is the same in every picture file made from it", () => {
    // Fails with the list of files to write again; `node brand/build.mjs` writes them.
    const said = execFileSync(process.execPath, ["brand/build.mjs", "--check"], { cwd: root, encoding: "utf8" });
    expect(said).toMatch(/files match the drawing/);
  }, 30_000);

  it("no longer shows the parent project's clip in the browser tab", () => {
    expect(readFileSync(path.join(root, "ui/public/favicon.svg"), "utf8")).not.toContain("8.414");
  });
});
