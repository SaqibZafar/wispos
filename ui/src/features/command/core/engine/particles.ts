import { BufferAttribute, BufferGeometry, Points, Sphere, Vector3 } from "three";
import { BODY, createMaterial, random, type CoreUniforms } from "./shared";

/** Largest cloud; quality draws a prefix of it, so the order is shuffled. */
export const FULL_PARTICLES = 112_000;
export const MINI_PARTICLES = 5_200;

const VERTEX = /* glsl */ `
${BODY}
uniform float uCount, uGain, uGrain;
in vec4 position; // four uniform randoms
in vec4 aCell;    // kind, sheet or line, two more randoms
out vec3 vLight;
out float vSoft;

void main() {
  float kind = aCell.x;
  vec4 s = position;
  // Each particle changes persona at its own moment, inner ones first.
  float m = smoothstep(0., 1., sat(uMorph * 1.8 - s.w * .8));
  float z = s.x * 2. - 1.;
  float a = s.y * TAU;
  vec3 n = vec3(sqrt(1. - z * z) * vec2(cos(a), sin(a)), z);
  vec3 p;
  float light, size, tint, hot = 0.;

  if (kind < .5) {
    // Folded sheets: several shells whose folds gather into bright creases.
    float k = aCell.y, crease;
    p = body(sheet(n, k, m, crease), s.w, m);
    light = mix(.30, .10, k / 4.) + mix(.62, .26, k / 4.) * crease * crease;
    tint = sat(.22 + crease * .85 - k * .05);
    hot = smoothstep(mix(.5, .72, m), 1.05, crease) * .8;
    size = .0056;
    // The front face stays open so the inside reads.
    float face = sat(dot(normalize(p), vec3(0., 0., 1.)));
    light *= mix(1., .45, face * face * step(k, 1.5));
  } else if (kind < 1.5) {
    // Latitude lines: ordered, instrument-like, and where speech is most legible.
    float row = aCell.y * 2. - 1.;
    float phi = s.x * TAU;
    vec3 b = vec3(sqrt(max(0., 1. - row * row)) * vec2(cos(phi), sin(phi)), row).xzy * 1.045;
    p = body(b, s.w, m);
    float wavefront = history(abs(b.z) * .5).y;
    light = uScan * (.30 + .5 * wavefront);
    tint = .55;
    hot = wavefront * .7;
    size = .0052;
  } else {
    // Loose motes on slow private orbits.
    float r = mix(1.06, 2.05, pow(aCell.y, 1.9));
    float turn = uSpin * (5. + floor(s.w * 10.)) * .05;
    vec3 b = n * r;
    b.xz = rot(b.xz, turn);
    p = mix(b, silhouette(b, 1.), m * .5) * mix(1., uScale, .5);
    light = .34 * (1. - smoothstep(1.1, 2.05, r)) + .03;
    tint = .35 + .5 * s.z;
    size = .0038 + .009 * pow(aCell.z, 9.);
  }

  float wind = smoothstep(0., 1., sat(uVortex * 1.7 - s.w * .7)) * step(kind, .5);
  if (wind > 0.) {
    float life;
    vec3 v = spiral(vec4(s.xyz, aCell.z), 3., life) * uScale;
    // Travel along an arc instead of cutting straight through the core.
    float r = mix(length(p), length(v), wind);
    p = normalize(mix(p, v, wind) + 1e-4) * r;
    float ends = smoothstep(0., .08, life) * smoothstep(1., .93, life);
    light = mix(light, ends * mix(.16, .62, life * life), wind);
    tint = mix(tint, .25 + .75 * life, wind);
    hot = mix(hot, smoothstep(.55, 1., life), wind);
  }

  vec4 view = viewMatrix * vec4(p, 1.);
  gl_Position = projectionMatrix * view;

  light *= mix(form(p), 1., wind * .8) * mix(1., .72, m);
  light *= uEnergy * (1. + uBeat * .35 + uVoice * .55);
  float gold = step(1. - uAccentShare * .055, s.z) * step(kind, 1.5);

  ink(length(p));
  vec3 color = mix(cDeep, cBase, tint);
  color = mix(color, cHot, hot * .75);
  color = mix(color, cAccent, gold * mix(.85, .2, m));
  color = mix(color, uAlarm, alarmAt(length(p)));

  // Quality changes fade the tail of the cloud and repay its light.
  float keep = smoothstep(uCount, uCount * .86, float(gl_VertexID));
  float px = size * uGrain * uView.z * uDist / -view.z * mix(.8, 1.25, s.w);
  float blur = abs(p.z - .35) * .12 * uView.w;
  float d = max(px + blur, 1.15);
  gl_PointSize = d + 1.;
  vSoft = d;
  vLight = color * light * keep * uGain * (px * px) / (d * d);
}
`;

const FRAGMENT = /* glsl */ `
in vec3 vLight;
in float vSoft;
out vec4 frag;
void main() {
  float r = length(gl_PointCoord - .5) * (vSoft + 1.);
  float a = sat(vSoft * .5 - r + .5);
  frag = vec4(vLight * a, 0.);
}
`;

export function createParticles(shared: CoreUniforms, total: number) {
  const next = random(0x5eed);
  const seeds = new Float32Array(total * 4);
  const cells = new Float32Array(total * 4);
  const lines = 30;
  const perSheet = [0, 0, 0, 0, 0];
  for (let i = 0; i < total; i++) {
    const at = i * 4;
    const pick = next();
    const kind = pick < 0.79 ? 0 : pick < 0.95 ? 1 : 2;
    seeds[at] = next();
    seeds[at + 1] = next();
    seeds[at + 2] = next();
    seeds[at + 3] = next();
    cells[at] = kind;
    cells[at + 1] = kind === 1 ? (Math.floor(next() * lines) + 0.5) / lines : next();
    cells[at + 2] = next();
    cells[at + 3] = next();
    if (kind === 0) {
      const sheet = next() < 0.44 ? 0 : 1 + Math.floor(next() * 4);
      // An additive recurrence covers the sheet evenly after any number of points:
      // folds then read as woven silk, not as glitter.
      const step = perSheet[sheet]++;
      seeds[at] = (0.5 + step * 0.7548776662466927) % 1;
      seeds[at + 1] = (0.5 + step * 0.5698402909980532) % 1;
      cells[at + 1] = sheet;
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(seeds, 4));
  geometry.setAttribute("aCell", new BufferAttribute(cells, 4));
  geometry.boundingSphere = new Sphere(new Vector3(), 4);
  const uniforms = { ...shared, uCount: { value: total }, uGain: { value: 1 }, uGrain: { value: 1 } };
  const points = new Points(geometry, createMaterial(uniforms, VERTEX, FRAGMENT));
  points.frustumCulled = false;
  return {
    object: points,
    setCount(count: number) {
      const shown = Math.min(total, count);
      geometry.setDrawRange(0, Math.ceil(shown));
      // `smoothstep` in the shader reaches zero exactly at the cut.
      uniforms.uCount.value = shown >= total ? total * 1.2 : shown;
      const share = shown / total;
      uniforms.uGain.value = share ** -0.55;
      uniforms.uGrain.value = share ** -0.18;
    },
  };
}
