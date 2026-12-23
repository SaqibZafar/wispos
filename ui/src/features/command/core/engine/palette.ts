import type { Vector3 } from "three";
import type { Look } from "./looks";
import type { CoreUniforms } from "./shared";

type Rgb = readonly [number, number, number];
interface Palette { deep: Rgb; base: Rgb; hot: Rgb; accent: Rgb; alarm: Rgb; bleed: Rgb }

/** Linear light, so these look darker here than on screen. */
const JARVIS: Palette = {
  deep: [0.008, 0.07, 0.30],
  base: [0.035, 0.40, 1.0],
  hot: [0.20, 0.78, 1.0],
  accent: [1.0, 0.52, 0.14],
  alarm: [1.0, 0.085, 0.045],
  bleed: [0.75, 0.95, 1.0],
};
const ULTRON: Palette = {
  deep: [0.15, 0.001, 0.005],
  base: [0.92, 0.014, 0.012],
  hot: [1.0, 0.20, 0.025],
  accent: [1.0, 0.41, 0.065],
  // Red cannot warn in a red room: this alarm is driven until it burns white.
  alarm: [1.9, 0.98, 0.46],
  bleed: [0.9, 0.34, 0.08],
};

const INKS = ["deep", "base", "hot", "accent"] as const;

function mix(out: Vector3, a: Rgb, b: Rgb, t: number) {
  out.set(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t);
}

function faded(out: Vector3, [r, g, b]: Rgb, grey: number) {
  const y = (r * 0.3 + g * 0.5 + b * 0.2) * 1.1;
  out.set(r + (y - r) * grey, g + (y - g) * grey, b + (y - b) * grey);
}

export function createPalette(uniforms: CoreUniforms) {
  return {
    update(morph: number, ease: number, look: Look) {
      const ink = uniforms.uInk.value;
      for (let i = 0; i < INKS.length; i++) {
        faded(ink[i], JARVIS[INKS[i]], look.grey);
        faded(ink[i + 4], ULTRON[INKS[i]], look.grey);
      }
      // Reaches the surface of the core after 0.5 s and the agents after 0.9 s.
      uniforms.uFront.value = -0.3 + 3.8 * morph ** 1.2;
      mix(uniforms.uAlarm.value, JARVIS.alarm, ULTRON.alarm, ease);
      mix(uniforms.uBleed.value, JARVIS.bleed, ULTRON.bleed, ease);
    },
  };
}
