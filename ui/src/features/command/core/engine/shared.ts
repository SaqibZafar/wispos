import {
  CustomBlending, DoubleSide, GLSL3, OneFactor, OneMinusSrcAlphaFactor, RawShaderMaterial, Vector2, Vector3, Vector4,
  type IUniform,
} from "three";
import { MAX_AGENTS } from "../agent-orbits";

export const HISTORY = 48;
/** Individually drawn agents plus the bundle that stands for the rest. */
export const AGENT_SLOTS = MAX_AGENTS + 1;

/** One set of uniform objects, shared by reference between every material. */
export function createUniforms() {
  return {
    uMorph: { value: 0 }, uEase: { value: 0 },
    /** Fold phases, wrapped to 2*PI on the CPU so they stay exact for days. */
    uPh0: { value: new Vector3() }, uPh1: { value: new Vector3() }, uPh2: { value: new Vector3() }, uPh3: { value: new Vector3() },
    /**
     * Running values wrap on the CPU too, so shaders may only multiply them by
     * factors that make the wrap a whole number of turns or periods.
     * Seconds and pulses wrap at 1000, inflow at 8, spin at 20 turns.
     */
    uClock: { value: 0 }, uPulse: { value: 0 }, uTravel: { value: 0 }, uInflow: { value: 0 }, uSpin: { value: 0 },
    uEnergy: { value: 1 }, uFold: { value: 1 }, uScale: { value: 1 }, uOpen: { value: 0 }, uVortex: { value: 0 },
    uScan: { value: 0 }, uStrands: { value: 0 }, uLattice: { value: 0 }, uNucleus: { value: 0 }, uGlow: { value: 0 },
    uAccentShare: { value: 0 }, uAlert: { value: 0 }, uBeat: { value: 0 }, uShake: { value: 0 },
    uShell: { value: 0 }, uHeat: { value: 0 }, uLinks: { value: 0 },
    uMic: { value: 0 }, uVoice: { value: 0 },
    /** x: microphone, y: voice, newest first, one entry per 1/60 s. */
    uHist: { value: Array.from({ length: HISTORY }, () => new Vector2()) },
    /** Deep, base, hot and accent colour: Jarvis, then Ultron. */
    uInk: { value: Array.from({ length: 8 }, () => new Vector3()) },
    /** How far from the centre Ultron's colours have spread. */
    uFront: { value: 0 },
    uAlarm: { value: new Vector3() },
    /** Render-target pixels: width, height, pixels per world unit at the origin, line scale. */
    uView: { value: new Vector4(1, 1, 1, 1) },
    /** Distance from the camera to the origin. */
    uDist: { value: 8 },
    uEye: { value: new Vector3() },
    /** Colour that over-exposed light leans towards before it turns white. */
    uBleed: { value: new Vector3(1, 1, 1) },
    /** Reduced motion, 0..1. */
    uCalm: { value: 0 },
  } satisfies Record<string, IUniform>;
}

export type CoreUniforms = ReturnType<typeof createUniforms>;

export const HEAD = /* glsl */ `
precision highp float;
precision highp int;
#define PI 3.14159265
#define TAU 6.28318531
uniform float uMorph, uEase, uClock, uSpin, uInflow, uPulse, uTravel;
uniform float uEnergy, uFold, uScale, uOpen, uVortex, uScan, uStrands, uLattice, uNucleus, uGlow;
uniform float uAccentShare, uAlert, uBeat, uShake, uShell, uHeat, uLinks, uMic, uVoice, uDist, uCalm;
uniform vec3 uPh0, uPh1, uPh2, uPh3;
uniform vec3 uInk[8], uAlarm;
uniform float uFront;
uniform vec4 uView;
float sat(float x) { return clamp(x, 0., 1.); }
float sq(float x) { return x * x; }
vec2 rot(vec2 p, float a) { float c = cos(a), s = sin(a); return vec2(c * p.x - s * p.y, s * p.x + c * p.y); }
// The alarm burns at the heart while the outer shell stays cold: mixing the two
// hues in one place would only make purple, or grey.
float alarmAt(float r) { return uAlert * smoothstep(.80, .42, r) * (1. - .85 * uEase); }
float hash1(float n) { return fract(sin(n * 91.3458) * 47453.5453); }

vec3 cDeep, cBase, cHot, cAccent;
// Sets the colours for a distance from the centre. A change of persona sweeps outwards,
// and its front burns white: a plain blend of blue and red would pass through purple.
void ink(float r) {
  float t = smoothstep(-.28, .28, uFront - min(r, 3.2));
  float burn = 4. * t * (1. - t);
  cDeep = mix(uInk[0], uInk[4], t) + burn * vec3(.20, .24, .12);
  cBase = mix(uInk[1], uInk[5], t) + burn * vec3(.67, .90, .55);
  cHot = mix(uInk[2], uInk[6], t) + burn * vec3(.80, .86, .79);
  cAccent = mix(uInk[3], uInk[7], t) + burn * .4;
}
`;

/** Vertex-side helpers: camera, history, and the deformations every body layer shares. */
export const BODY = /* glsl */ `
uniform mat4 viewMatrix, projectionMatrix;
uniform vec2 uHist[${HISTORY}];

vec2 history(float x) {
  float f = clamp(x, 0., 1.) * ${HISTORY - 2}.;
  int i = int(f);
  return mix(uHist[i], uHist[i + 1], fract(f));
}

// Sine for Jarvis, triangle for Ultron: the same folds, silk or crystal.
vec3 wave(vec3 x, float angular) {
  vec3 s = sin(x);
  return mix(s, asin(s * .9995) * .72, angular);
}

// Jarvis folds around turning axes, which keeps the body point-symmetric and calm.
// Ultron slides the phases instead, so its mass is never evenly spread.
vec3 folds(vec3 n, float amp, float k, float m) {
  vec3 q = n, x = n.yzx;
  x.xy = rot(x.xy, (uPh0.x + k * 1.3) * (1. - m));
  q += amp * .52 * wave(x * 2.3 + (uPh0 + k * vec3(1.3, 2.1, .7)) * m, m);
  x = q.zxy;
  x.yz = rot(x.yz, (uPh1.y + k * 2.1) * (1. - m));
  q += amp * .30 * wave(x * 3.9 + (uPh1 + k * vec3(.3, 1.9, 2.6)) * m, m);
  x = q.yzx;
  x.xz = rot(x.xz, (uPh2.z + k * .8) * (1. - m));
  q += amp * .15 * wave(x * 7.1 + (uPh2 + k * vec3(2.2, .4, 1.1)) * m, m);
  return q;
}

// One folded sheet. "crease" rises where the sheet gathers into an edge.
vec3 sheet(vec3 n, float k, float m, out float crease) {
  float shell = mix(1., .38, k / 4.);
  vec3 q = folds(n, uFold * mix(.92, 1.1, m), k, m);
  float stretch = length(q);
  crease = sat(1.5 - stretch);
  return q / stretch * shell * mix(1., stretch, mix(.03 + .06 * k, .62, m)) * mix(1., .93, m);
}

// A sphere for Jarvis; a leaning, tapered crystal for Ultron.
vec3 silhouette(vec3 p, float m) {
  vec3 d = normalize(p + 1e-5);
  float facet = 1. / (abs(d.x) + abs(d.y) * .74 + abs(d.z));
  vec3 u = p * (.30 + .72 * facet);
  u.y *= 1.04 - .10 * d.y;
  u.x += .07 * u.y;
  return mix(p, u, m);
}

const vec3 IRIS = vec3(.1185, .0691, .9905);

// Turns, breathes, speaks and opens the body. Input and output are world units.
vec3 body(vec3 p, float rnd, float m) {
  p = silhouette(p, m);
  float r = length(p) + 1e-5;
  p.xz = rot(p.xz, uSpin + uVortex * (1. - r) * 1.1);
  p.xy = rot(p.xy, .22 - .1 * m);
  p.yz = rot(p.yz, .30 + .12 * m);
  vec3 d = p / r;

  float c = clamp(dot(d, IRIS), -1., 1.);
  float theta = acos(c);
  vec2 past = history(theta * .42);

  // Voice leaves the front pole and runs over the surface; the limb answers at once.
  float grain = sin(d.x * 9. + uPh3.x) * sin(d.y * 11. - uPh3.y) * sin(d.z * 7. + uPh3.z);
  float ridge = mix(grain, sign(grain) * sqrt(abs(grain)) , m);
  float lift = past.y * (.13 + .16 * ridge) + uVoice * (.045 + .11 * ridge * (1. - abs(c)));
  lift += past.x * .10 * uOpen * sin(theta * 15. - uPh3.x * 2.);
  lift += uBeat * (.035 + .03 * m * rnd);
  r *= 1. + lift * smoothstep(.15, .75, r);

  float lo = mix(1.0, .62, m) * uOpen;
  float wide = lo + (PI - lo) * theta / PI;
  vec3 side = normalize(d - IRIS * c + 1e-5);
  d = IRIS * cos(wide) + side * sin(wide);
  r *= 1. + uOpen * .12 * exp(-sq((wide - lo) * 3.2));

  p = d * r * uScale;
  p += uShake * .035 * r * (vec3(hash1(rnd * 7. + floor(uClock * 24.)), hash1(rnd * 13. + floor(uClock * 24.)), 0.) - .5);
  return p;
}

// A key light from the upper left and a dark far side give the body volume.
float form(vec3 p) {
  float r = length(p) + 1e-4;
  float key = dot(p / r, vec3(-.52, .66, .54)) * .5 + .5;
  return mix(.42, 1.28, key * key) * mix(.26, 1.08, smoothstep(-1., .9, p.z));
}

// Winds a point into a tilted spiral that sinks towards the centre.
vec3 spiral(vec4 seed, float arms, out float life) {
  float speed = 1. + floor(seed.x * 8.) / 8.;
  life = fract(seed.y + uInflow * speed);
  float r = mix(1.42, .07, pow(life, .82));
  float arm = floor(seed.z * arms) / arms * TAU;
  float strand = floor(seed.w * 7.) / 7.;
  float spread = (fract(seed.w * 7.) - .5) * .13 + (strand - .5) * .95;
  float a = arm + spread / sqrt(r + .12) - 2.35 * log(r) - uSpin * 1.6;
  a = mix(a, floor(a * 3.5) / 3.5 + smoothstep(.55, 1., fract(a * 3.5)) / 3.5, uEase * .55);
  float lift = (fract(seed.x * 57.31 + seed.w * 13.7) - .5) * mix(.55, .22, r / 1.42) * r;
  vec3 p = vec3(cos(a) * r, lift + .10 * sin(a * 2. + r * 5.) * r, sin(a) * r);
  p.yz = rot(p.yz, .92);
  p.xy = rot(p.xy, -.28);
  return p;
}
`;

/** Fragment-side helpers. Widths are in the same unit as `px`, the size of one pixel. */
export const LINES = /* glsl */ `
// Coverage of a line. Below one pixel it stays one pixel wide and dims instead.
float line(float d, float halfWidth, float px) {
  float w = max(halfWidth, px * .5);
  return sat((w - abs(d)) / px + .5) * min(1., halfWidth / (px * .5));
}
float edge(float d, float px) { return sat(d / px + .5); }
`;

type MaterialOptions = { depthTest?: boolean; depthWrite?: boolean };

/** Premultiplied output: alpha 0 adds light, alpha 1 covers what is behind. */
export function createMaterial(
  uniforms: Record<string, IUniform>,
  vertexShader: string,
  fragmentShader: string,
  { depthTest = true, depthWrite = false }: MaterialOptions = {},
): RawShaderMaterial {
  return new RawShaderMaterial({
    glslVersion: GLSL3,
    uniforms,
    vertexShader: HEAD + vertexShader,
    fragmentShader: `${HEAD}${fragmentShader}`,
    transparent: true,
    blending: CustomBlending,
    blendSrc: OneFactor,
    blendDst: OneMinusSrcAlphaFactor,
    depthTest,
    depthWrite,
    side: DoubleSide,
  });
}

/** Small seeded generator, so the core has the same character on every start. */
export function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
