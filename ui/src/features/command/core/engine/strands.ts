import { BufferAttribute, InstancedBufferAttribute, InstancedBufferGeometry, Mesh } from "three";
import { BODY, createMaterial, LINES, random, type CoreUniforms } from "./shared";

/** A flat strip along x (0..1) with y = -1 / +1, for lines widened on screen. */
export function stripGeometry(segments: number): InstancedBufferGeometry {
  const geometry = new InstancedBufferGeometry();
  const corners = new Float32Array((segments + 1) * 2 * 3);
  const index = new Uint16Array(segments * 6);
  for (let i = 0; i <= segments; i++) {
    corners.set([i / segments, -1, 0, i / segments, 1, 0], i * 6);
    if (i < segments) index.set([i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3], i * 6);
  }
  geometry.setAttribute("position", new BufferAttribute(corners, 3));
  geometry.setIndex(new BufferAttribute(index, 1));
  return geometry;
}

/** Projects two nearby points and pushes the vertex sideways by whole pixels. */
export const RIBBON = /* glsl */ `
vec4 ribbon(vec3 here, vec3 ahead, float side, float halfPx) {
  vec4 a = projectionMatrix * viewMatrix * vec4(here, 1.);
  vec4 b = projectionMatrix * viewMatrix * vec4(ahead, 1.);
  vec2 dir = (b.xy / b.w - a.xy / a.w) * uView.xy;
  float len = length(dir);
  dir = len > 1e-5 ? dir / len : vec2(1., 0.);
  a.xy += vec2(-dir.y, dir.x) * side * halfPx * 2. / uView.xy * a.w;
  return a;
}
`;

const VERTEX = /* glsl */ `
${BODY}
${RIBBON}
in vec3 position;
in vec4 aSeed; // start direction (2), radius, random
out vec3 vLight;
out vec2 vAcross; // offset and half width, px

// Two crossed ABC flows: divergence free, so lines wander without bunching up.
vec3 flowField(vec3 p) {
  vec3 q = p * 2.2 + uPh3;
  vec3 a = vec3(sin(q.z) + .8 * cos(q.y), .9 * sin(q.x) + cos(q.z), .8 * sin(q.y) + .9 * cos(q.x));
  q = p.zxy * 4.3 - uPh1;
  a += .55 * vec3(.8 * sin(q.z) + cos(q.y), sin(q.x) + .9 * cos(q.z), .9 * sin(q.y) + .8 * cos(q.x));
  return a;
}

void main() {
  float s = position.x;
  float m = smoothstep(0., 1., sat(uMorph * 1.8 - aSeed.w * .8));
  float z = aSeed.x * 2. - 1.;
  float a = aSeed.y * TAU;
  float shell = mix(.66, 1.05, sqrt(aSeed.z));
  vec3 p = vec3(sqrt(1. - z * z) * vec2(cos(a), sin(a)), z).xzy * shell;

  // Ultron reads the flow every third step only, which breaks the line into jagged runs.
  const int STEPS = 15;
  float reach = mix(2.5, 1.35, m) * mix(.6, 1.25, fract(aSeed.w * 7.13));
  vec3 v = vec3(0.), held = vec3(0.);
  for (int i = 0; i < STEPS; i++) {
    float part = sat(s * float(STEPS) - float(i));
    if (part <= 0.) break;
    vec3 f = flowField(p);
    if (i % 3 == 0) held = f;
    v = mix(f, held * 1.15, m);
    vec3 up = normalize(p);
    v -= up * dot(v, up) * .9;
    p += v * part * reach / float(STEPS) * .42;
    p = normalize(p) * mix(length(p), shell, .22 * (1. - m));
  }
  vec3 q = p + v * .012;
  float away = uVoice * .10 * sin(s * PI) + uBeat * .03;
  p *= 1. + away; q *= 1. + away;

  vec3 here = body(p, aSeed.w, m);
  vec3 ahead = body(q, aSeed.w, m);
  if (uVortex > 0.) {
    // Comb the lines around the axis the particles wind towards.
    float pull = uVortex * .9;
    float r0 = length(here), r1 = length(ahead);
    here = mix(here, here * mix(1., .72, s), pull);
    ahead = mix(ahead, ahead * mix(1., .72, s), pull);
    here.xy = rot(here.xy, pull * 1.5 / (r0 + .35));
    ahead.xy = rot(ahead.xy, pull * 1.5 / (r1 + .35));
  }

  float px = uView.w;
  float halfPx = px * mix(.45, .85, fract(aSeed.w * 3.7)) + 1.;
  gl_Position = ribbon(here, ahead, position.y, halfPx + 1.);
  vAcross = vec2(position.y * (halfPx + 1.), halfPx - 1.);

  // Glints run along each line; Ultron's arrive as hard bursts.
  float t = fract(s * .8 - uPulse * .22 - aSeed.w * 5.);
  float glint = mix(exp(-t * 4.2) * .62, exp(-t * 13.) + .5 * exp(-abs(t - .12) * 40.), m);
  float ends = smoothstep(0., .16, s) * smoothstep(1., .70, s);
  float light = ends * (.07 + .85 * glint) * form(here) * mix(1., step(aSeed.z, .45) * .9, m) * uStrands * (1. + uBeat * .5 + uVoice * .7);
  ink(length(here));
  vec3 color = mix(mix(cDeep, cBase, .8), cHot, glint * .85);
  color = mix(color, cAccent, step(1. - uAccentShare * .3, fract(aSeed.w * 11.3)) * mix(.9, .2, m));
  color = mix(color, uAlarm, max(alarmAt(length(here)), uAlert * step(.86, fract(aSeed.w * 17.9))));
  vLight = color * light;
}
`;

const FRAGMENT = /* glsl */ `
${LINES}
in vec3 vLight;
in vec2 vAcross;
out vec4 frag;
void main() { frag = vec4(vLight * line(vAcross.x, vAcross.y, 1.), 0.); }
`;

export function createStrands(shared: CoreUniforms, total: number) {
  const next = random(0xf1be);
  const seeds = new Float32Array(total * 4);
  for (let i = 0; i < seeds.length; i++) seeds[i] = next();
  const geometry = stripGeometry(72);
  geometry.setAttribute("aSeed", new InstancedBufferAttribute(seeds, 4));
  geometry.instanceCount = total;
  const mesh = new Mesh(geometry, createMaterial(shared, VERTEX, FRAGMENT));
  mesh.frustumCulled = false;
  return {
    object: mesh,
    setShare(share: number) {
      geometry.instanceCount = Math.max(1, Math.round(total * share));
    },
  };
}
