import { InstancedBufferAttribute, Mesh } from "three";
import type { Layer } from "./engine";
import { BODY, createMaterial, LINES, random, type CoreUniforms } from "./shared";
import { RIBBON, stripGeometry } from "./strands";

/** Synapses inside the body. Pulses spread along the graph from its centre. */

const NODES = 130;

const PLACE = /* glsl */ `
vec3 place(vec3 p, float rnd, float m) {
  p += .055 * sin(p.yzx * 4.1 + uPh1) + .03 * sin(p.zxy * 7.3 - uPh2);
  float pull = uVortex * .55;
  p.xz = rot(p.xz, pull * 1.2 / (length(p) + .3));
  return body(p * mix(1., .86, uVortex), rnd, m);
}
`;

const FIRING = /* glsl */ `
// Activity at graph distance d. The factor keeps the wrap of uPulse invisible.
float firing(float d, float rnd) {
  float t = fract((d - uPulse) * .62 + rnd * .16);
  return exp(-abs(t - .5) * 13.);
}
`;

const VERTEX = /* glsl */ `
${BODY}
${RIBBON}
${PLACE}
in vec3 position;
in vec4 aFrom; // node, graph distance
in vec4 aTo;
in float aRandom;
out vec3 vAcross;
out vec4 vReach;
void main() {
  float m = uEase;
  vec3 a = place(aFrom.xyz, aRandom, m), b = place(aTo.xyz, aRandom, m);
  // A slight bow, or a kink for Ultron, so it reads as grown rather than drawn.
  vec3 bow = cross(b - a, vec3(.3, .9, .2)) * (aRandom - .5) * .5;
  float s = position.x;
  float arch = mix(s * (1. - s) * 4., 1. - abs(s * 2. - 1.), m);
  vec3 here = mix(a, b, s) + bow * arch;
  float s2 = s + .01;
  vec3 ahead = mix(a, b, s2) + bow * mix(s2 * (1. - s2) * 4., 1. - abs(s2 * 2. - 1.), m);
  float halfPx = 3.6 * uView.w;
  gl_Position = ribbon(here, ahead, position.y, halfPx);
  vAcross = vec3(position.y * halfPx, s, aRandom);
  vReach = vec4(aFrom.w, aTo.w, sat((here.z + 1.) / 2.), length(here));
}
`;

const FRAGMENT = /* glsl */ `
${LINES}
in vec3 vAcross;
in vec4 vReach;
out vec4 frag;
${FIRING}
void main() {
  float d = mix(vReach.x, vReach.y, vAcross.y);
  float fire = firing(d, vAcross.z);
  float core = line(vAcross.x, .42 * uView.w, 1.);
  float glow = exp(-sq(vAcross.x / (1.5 * uView.w)));
  float light = core * (.10 + .9 * fire) + glow * fire * fire * .8;
  light *= mix(.35, 1.1, vReach.z) * uLattice * mix(1., .7, uEase);
  ink(vReach.w);
  vec3 color = mix(cBase, cHot, sat(.2 + fire));
  color = mix(color, cAccent, sat(fire * 1.4 - .2) * mix(.25, .9, uAccentShare) * step(.45, vAcross.z));
  color = mix(color, uAlarm, uAlert * .75);
  frag = vec4(color * light, 0.);
}
`;

const NODE_VERTEX = /* glsl */ `
${BODY}
${PLACE}
${FIRING}
in vec3 position;
in vec4 aFrom;
in float aRandom;
out vec2 vAt;
out vec4 vNode;
flat out float vFar;
void main() {
  vec3 p = place(aFrom.xyz, aRandom, uEase);
  vec4 clip = projectionMatrix * viewMatrix * vec4(p, 1.);
  float fire = firing(aFrom.w, aRandom);
  float r = (2.2 + 2.4 * aRandom * aRandom + fire * 2.) * uView.w * mix(.7, 1.2, sat((p.z + 1.) / 2.)) + 2.;
  vec2 corner = vec2(position.x * 2. - 1., position.y);
  clip.xy += corner * r * 2. / uView.xy * clip.w;
  gl_Position = clip;
  vAt = corner * r;
  vNode = vec4(r - 2., fire, sat((p.z + 1.) / 2.), aRandom);
  vFar = length(p);
}
`;

const NODE_FRAGMENT = /* glsl */ `
${LINES}
in vec2 vAt;
in vec4 vNode;
flat in float vFar;
out vec4 frag;
void main() {
  float r = mix(length(vAt), abs(vAt.x) + abs(vAt.y), uEase);
  float dotted = edge(vNode.x * .42 - r, 1.);
  float ring = line(r - vNode.x * .92, .5, 1.) * step(.55, vNode.w);
  float light = (dotted * (.35 + 1.4 * vNode.y) + ring * (.22 + .6 * vNode.y)) * mix(.35, 1.1, vNode.z) * uLattice;
  ink(vFar);
  vec3 color = mix(cBase, cHot, .5 + .5 * vNode.y);
  color = mix(color, cAccent, step(1. - uAccentShare * .4, fract(vNode.w * 7.7)) * .9);
  color = mix(color, uAlarm, uAlert * .75);
  frag = vec4(color * light, 0.);
}
`;

function grow() {
  const next = random(0x1a77);
  const points: number[][] = [[0, 0, 0]];
  for (let tries = 0; points.length < NODES && tries < 60_000; tries++) {
    const p = [next() * 2 - 1, next() * 2 - 1, next() * 2 - 1];
    const r = Math.hypot(p[0], p[1], p[2]);
    // Denser towards the middle, empty right around the nucleus.
    if (r > 1 || r < 0.26 || next() > 1.15 - r * 0.7) continue;
    const q = p.map((value) => value * 0.86);
    if (points.every((o) => (o[0] - q[0]) ** 2 + (o[1] - q[1]) ** 2 + (o[2] - q[2]) ** 2 > 0.033)) points.push(q);
  }
  const span = (a: number, b: number) => Math.hypot(points[a][0] - points[b][0], points[a][1] - points[b][1], points[a][2] - points[b][2]);
  const links = new Map<string, [number, number]>();
  points.forEach((_, a) => {
    const nearest = points.map((__, b) => b).filter((b) => b !== a).sort((x, y) => span(a, x) - span(a, y));
    for (const b of nearest.slice(0, a === 0 ? 9 : 3)) links.set(`${Math.min(a, b)}:${Math.max(a, b)}`, [a, b]);
  });
  // Shortest path from the centre; every pulse follows it.
  const distance = points.map((_, i) => (i === 0 ? 0 : Infinity));
  for (let changed = true; changed;) {
    changed = false;
    for (const [a, b] of links.values()) {
      const length = span(a, b);
      if (distance[a] + length < distance[b] - 1e-6) { distance[b] = distance[a] + length; changed = true; }
      if (distance[b] + length < distance[a] - 1e-6) { distance[a] = distance[b] + length; changed = true; }
    }
  }
  const edges = [...links.values()].map(([a, b]) => (distance[a] <= distance[b] ? [a, b] : [b, a]));
  return { points, distance: distance.map((d) => (Number.isFinite(d) ? d : 1.5)), edges, next };
}

export function createLattice(shared: CoreUniforms): Layer {
  const { points, distance, edges, next } = grow();
  const vec = (i: number) => [...points[i], distance[i]];

  const lines = stripGeometry(8);
  lines.setAttribute("aFrom", new InstancedBufferAttribute(Float32Array.from(edges.flatMap(([a]) => vec(a))), 4));
  lines.setAttribute("aTo", new InstancedBufferAttribute(Float32Array.from(edges.flatMap(([, b]) => vec(b))), 4));
  lines.setAttribute("aRandom", new InstancedBufferAttribute(Float32Array.from(edges, next), 1));
  lines.instanceCount = edges.length;
  const web = new Mesh(lines, createMaterial(shared, VERTEX, FRAGMENT));
  web.frustumCulled = false;

  const dots = stripGeometry(1);
  dots.setAttribute("aFrom", new InstancedBufferAttribute(Float32Array.from(points.flatMap((_, i) => vec(i))), 4));
  dots.setAttribute("aRandom", new InstancedBufferAttribute(Float32Array.from(points, next), 1));
  dots.instanceCount = points.length;
  const cells = new Mesh(dots, createMaterial(shared, NODE_VERTEX, NODE_FRAGMENT));
  cells.frustumCulled = false;
  web.add(cells);
  return { object: web };
}
