import { describe, expect, it } from "vitest";
import type { CoreState, PersonaId } from "../../contract";
import { LOOK_KEYS, LookBlender, lookFor, PERSONA_MORPH_SECONDS } from "./looks";

const run = (blender: LookBlender, seconds: number, fps = 60) => {
  for (let i = 0; i < Math.round(seconds * fps); i++) blender.step(1 / fps);
};

describe("LookBlender", () => {
  it.each<[PersonaId, CoreState]>([["jarvis", "thinking"], ["ultron", "alert"]])("arrives at %s %s", (persona, state) => {
    const blender = new LookBlender("jarvis", "idle");
    blender.set(persona, state);
    run(blender, 3);
    expect(blender.settling).toBe(false);
    expect(blender.morph).toBe(persona === "ultron" ? 1 : 0);
    const goal = lookFor(persona, state);
    for (const key of LOOK_KEYS) expect(blender.value[key]).toBeCloseTo(goal[key], 1);
  });

  it("can be interrupted at any moment without a jump", () => {
    const dt = 1 / 144;
    const blender = new LookBlender("jarvis", "idle");
    const wishes: [PersonaId, CoreState][] = [["jarvis", "alert"], ["ultron", "listening"], ["jarvis", "offline"], ["ultron", "thinking"], ["jarvis", "idle"]];
    let before = { ...blender.value };
    let morph = blender.morph;
    for (let i = 0; i < 400; i++) {
      if (i % 23 === 0) blender.set(...wishes[(i / 23) % wishes.length]);
      blender.step(dt);
      // No value may cross more than a tenth of its whole range within a frame.
      for (const key of LOOK_KEYS) {
        const all = wishes.map(([persona, state]) => lookFor(persona, state)[key]);
        const range = Math.max(...all) - Math.min(...all);
        expect(Math.abs(blender.value[key] - before[key])).toBeLessThanOrEqual(range * 0.1 + 1e-9);
      }
      expect(Math.abs(blender.morph - morph)).toBeLessThanOrEqual(dt / PERSONA_MORPH_SECONDS + 1e-9);
      before = { ...blender.value };
      morph = blender.morph;
    }
  });

  it("changes persona in the agreed time", () => {
    const blender = new LookBlender("jarvis", "idle");
    blender.set("ultron", "idle");
    run(blender, PERSONA_MORPH_SECONDS / 2);
    expect(blender.ease).toBeCloseTo(0.5, 1);
    run(blender, PERSONA_MORPH_SECONDS / 2 + 0.05);
    expect(blender.ease).toBe(1);
  });

  it("looks the same at 60 and 144 frames per second", () => {
    const [slow, fast] = [60, 144].map((fps) => {
      const blender = new LookBlender("jarvis", "idle");
      blender.set("jarvis", "thinking");
      run(blender, 0.25, fps);
      return blender.value;
    });
    for (const key of LOOK_KEYS) expect(slow[key]).toBeCloseTo(fast[key], 1);
  });
});
