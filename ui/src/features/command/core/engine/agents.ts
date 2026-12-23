import {
  BufferAttribute, BufferGeometry, DynamicDrawUsage, Group, InstancedBufferAttribute, Mesh, Points, Vector3, Vector4,
} from "three";
import { AgentOrbits, ORBITS, WIDEST } from "../agent-orbits";
import { ANCHOR_STRIDE, type RendererAgent } from "../protocol";
import type { FrameInfo, Layer } from "./engine";
import { AGENT_SLOTS, createMaterial, LINES, random, type CoreUniforms } from "./shared";
import { RIBBON, stripGeometry } from "./strands";

const SPARKS = 2600;
const NODE_PX = 13;

const CAMERA = /* glsl */ `
uniform mat4 viewMatrix, projectionMatrix;
`;

/** The path from the body's surface to an agent: leaves straight, arrives bent. */
const PATH = /* glsl */ `
vec3 path(vec3 node, float rnd, float s) {
  vec3 dir = normalize(node);
  vec3 from = dir * 1.10 * uScale;
  vec3 to = node;
  vec3 aside = normalize(cross(dir, vec3(0., .25, 1.)));
  vec3 bend = mix(from, to, .45) + aside * (rnd - .5) * .95 + dir * .06;
  vec3 curve = mix(mix(from, bend, s), mix(bend, to, s), s);
  // Ultron's links are two straight strokes with a hard elbow.
  vec3 elbow = mix(from, to, .5) + aside * (rnd - .5) * .55;
  vec3 stroke = s < .5 ? mix(from, elbow, s * 2.) : mix(elbow, to, s * 2. - 1.);
  return mix(curve, stroke, uEase);
}
`;

const COLORS = /* glsl */ `
vec3 failed() { return mix(vec3(1., .045, .03), vec3(1., .02, .05), uEase); }
float flicker(float rnd) {
  float t = floor(uClock * 11. + rnd * 50.);
  return mix(.35 + .65 * step(.38, hash1(t * 1.7 + rnd * 9.)) , .8, uCalm);
}
`;

const LINK_VERTEX = /* glsl */ `
${CAMERA}
${RIBBON}
${PATH}
in vec3 position;
in vec4 aNode;   // position, presence
in vec4 aStatus; // running, paused, error, idle
in vec3 aExtra;  // random, hover, bundle
out vec4 vAt;
flat out vec4 vStatus;
flat out vec3 vExtra;
out float vFar;
void main() {
  float s = position.x;
  vec3 here = path(aNode.xyz, aExtra.x, s);
  vec3 ahead = path(aNode.xyz, aExtra.x, s + .004);
  float halfPx = 4. * uView.w;
  gl_Position = ribbon(here, ahead, position.y, halfPx);
  float span = length(aNode.xyz) - 1.1;
  vAt = vec4(position.y * halfPx, s, span, sat((here.z + 1.6) / 3.2));
  vStatus = aStatus * aNode.w * (1. - aExtra.z);
  vExtra = aExtra;
  vFar = length(here);
}
`;

const LINK_FRAGMENT = /* glsl */ `
${LINES}
${COLORS}
in vec4 vAt;
flat in vec4 vStatus;
flat in vec3 vExtra;
in float vFar;
out vec4 frag;
void main() {
  ink(vFar);
  float s = vAt.y, along = s * vAt.z, w = uView.w;
  float thin = line(vAt.x, .42 * w, 1.);
  float soft = exp(-sq(vAt.x / (1.6 * w)));
  // Running: packets of energy race outwards, brightest while the core works.
  float beat = along * 1.15 - uTravel + vExtra.x * 7.;
  float t = fract(beat);
  float packet = exp(-(1. - t) * mix(5.5, 9., uEase));
  float run = vStatus.x * (.22 + .25 * uLinks);
  vec3 flow = mix(cHot, cAccent, sat(uLinks * 1.5 - .35));
  vec3 light = mix(cBase, flow, .5) * thin * run;
  light += flow * (thin * 1.5 + soft * .75) * packet * vStatus.x * (.40 + 1.0 * uLinks);
  // Idle: barely there. Paused: a still, dotted trace.
  light += cBase * thin * vStatus.w * .10;
  light += cBase * thin * vStatus.y * .16 * step(.5, fract(along * 14.));
  // Failed: the line is torn and sputters.
  float torn = step(.36, hash1(floor(along * 11.) + floor(uClock * 6. + vExtra.x * 9.) * mix(1., 0., uCalm)));
  light += failed() * (thin + soft * .35) * vStatus.z * torn * flicker(vExtra.x) * .75;
  light += mix(cHot, flow, .3) * (thin * .8 + soft * .22) * vExtra.y;
  light *= smoothstep(0., .10, s) * smoothstep(1., .955, s) * mix(.45, 1.1, vAt.w);
  frag = vec4(light, 0.);
}
`;

const NODE_VERTEX = /* glsl */ `
${CAMERA}
in vec3 position;
in vec4 aNode;
in vec4 aStatus;
in vec3 aExtra;
out vec2 vAt;
flat out vec4 vStatus;
flat out vec3 vExtra;
flat out vec3 vDepth;
void main() {
  vec4 view = viewMatrix * vec4(aNode.xyz, 1.);
  vec4 clip = projectionMatrix * view;
  float scale = uDist / -view.z * uView.w * (.4 + .6 * aNode.w);
  vec2 corner = vec2(position.x * 2. - 1., position.y);
  float reach = 34.;
  clip.xy += corner * reach * scale * 2. / uView.xy * clip.w;
  gl_Position = clip;
  vAt = corner * reach;
  vStatus = aStatus * aNode.w;
  vExtra = aExtra;
  vDepth = vec3(sat((aNode.z + 1.6) / 3.2), 1. / scale, length(aNode.xyz));
}
`;

const NODE_FRAGMENT = /* glsl */ `
${LINES}
${COLORS}
in vec2 vAt;
flat in vec4 vStatus;
flat in vec3 vExtra;
flat in vec3 vDepth;
out vec4 frag;

void main() {
  ink(vDepth.z);
  vec2 p = vAt;
  float px = vDepth.y;
  float round_ = length(p);
  float r = mix(round_, (abs(p.x) + abs(p.y)) * .80, uEase);
  float a = atan(p.y, p.x) / TAU;
  float seed = vExtra.x;
  vec3 light = vec3(0.);

  if (vExtra.z > .5) {
    // Everyone else: a small swarm.
    float swarm = 0.;
    for (int i = 0; i < 9; i++) {
      float k = float(i);
      float turn = k * 2.4 + uClock * TAU * .008 * (5. + mod(k, 3.));
      vec2 q = p - vec2(cos(turn), sin(turn) * .75) * (3.2 + 1.15 * k);
      swarm += edge(1.5 - length(q), px) * (.45 + .06 * k);
    }
    light = mix(cBase, cHot, .4) * (swarm + line(r - 17., .4, px) * .22) * vStatus.w;
  } else {
    vec3 live = mix(cHot, cAccent, sat(uLinks * 1.4 - .3 + uEase * .35));
    float beat = .8 + .2 * sin(uClock * TAU * .8 + seed * 20.);
    // Running: solid, ringed, radiant.
    float gap = fract(a + uClock * .22 + seed);
    float on = edge(3.9 - r, px) * 1.5;
    on += line(r - 8.2, .62, px) * edge(gap - .16, px / (TAU * 8.));
    vec3 halo = live * exp(-round_ / 5.2) * .55 * beat;
    light += (mix(live, vec3(1.), .35) * on + halo) * vStatus.x;
    // Idle: a soft point in a faint ring.
    light += cBase * (edge(2.7 - r, px) * .85 + line(r - 6.6, .4, px) * .32 + exp(-round_ / 4.5) * .16) * vStatus.w;
    // Paused: hollow, with two bars.
    float bars = edge(2.5 - abs(p.y), px) * line(abs(p.x) - 1.75, .55, px);
    light += mix(cBase, vec3(.42, .46, .52), .55) * (line(r - 7., .6, px) * .62 + bars * .72) * vStatus.y;
    // Failed: a crossed, broken outline that sputters.
    vec2 q = rot(p, PI * .25);
    float cross_ = max(edge(4.4 - abs(q.x), px) * line(q.y, .75, px), edge(4.4 - abs(q.y), px) * line(q.x, .75, px));
    float shell = line(r - 9., .75, px) * step(.30, fract(a * 3. + uClock * .12));
    light += failed() * (cross_ * 1.7 + shell * 1.3 + exp(-round_ / 6.5) * .75) * flicker(seed) * vStatus.z;
    // Hover: a targeting bracket closes in.
    float reach = mix(20., 14.5, vExtra.y);
    vec2 b = abs(p);
    float box = max(b.x, b.y);
    light += mix(cHot, vec3(1.), .4) * line(box - reach, .6, px) * step(reach - 5.5, min(b.x, b.y)) * vExtra.y * 1.2;
  }
  frag = vec4(light * mix(.55, 1.15, vDepth.x), 0.);
}
`;

const ORBIT_VERTEX = /* glsl */ `
${CAMERA}
${RIBBON}
in vec3 position;
in vec4 aOrbit; // radius, stretch, azimuth, light
in float aLean;
out vec4 vAt;
out float vFar;
vec3 at(float a) {
  float c = cos(a) * aOrbit.x * aOrbit.y, s = sin(a) * aOrbit.x;
  float ct = cos(aLean), cp = cos(aOrbit.z), sp = sin(aOrbit.z);
  float along = c * cp + s * sp;
  return vec3(c * ct + cp * along * (1. - ct), s * ct + sp * along * (1. - ct), (c * sp - s * cp) * sin(aLean));
}
void main() {
  float a = position.x * TAU;
  vec3 here = at(a);
  float halfPx = .6 * uView.w + 1.;
  gl_Position = ribbon(here, at(a + .002), position.y, halfPx);
  vAt = vec4(position.y * halfPx, a * aOrbit.x, sat((here.z + 1.6) / 3.2), aOrbit.w);
  vFar = length(here);
}
`;

const ORBIT_FRAGMENT = /* glsl */ `
${LINES}
in vec4 vAt;
in float vFar;
out vec4 frag;
void main() {
  ink(vFar);
  float dash = mix(1., step(.34, fract(vAt.y * 9.)), .7);
  float light = line(vAt.x, .4 * uView.w, 1.) * dash * mix(.07, .25, vAt.z) * vAt.w;
  frag = vec4(cBase * light, 0.);
}
`;

const SPARK_VERTEX = /* glsl */ `
${CAMERA}
${PATH}
uniform vec4 uTargets[${AGENT_SLOTS}];
uniform float uTargetCount;
in vec4 position;
out vec3 vLight;
out float vSoft;
void main() {
  if (uTargetCount < .5 || uLinks < .01) { gl_Position = vec4(2., 2., 2., 1.); gl_PointSize = 1.; vLight = vec3(0.); vSoft = 1.; return; }
  int pick = int(floor(position.x * uTargetCount));
  vec4 node = uTargets[pick];
  float speed = floor(300. + 450. * position.z) * .001;
  float s = fract(position.y + uClock * speed);
  vec3 p = path(node.xyz, node.w, s * .97);
  // Loose at the core, gathered at the agent.
  float wide = .085 * sin(s * PI) * (1.1 - s * .7);
  float turn = position.w * TAU + s * 9. + uClock * TAU * .32;
  vec3 dir = normalize(node.xyz);
  vec3 u = normalize(cross(dir, vec3(.2, .3, 1.))), v = cross(dir, u);
  p += (u * cos(turn) + v * sin(turn)) * wide * sqrt(position.z);
  vec4 view = viewMatrix * vec4(p, 1.);
  gl_Position = projectionMatrix * view;
  float px = mix(1.1, 2.1, position.w * position.w) * uView.w * uDist / -view.z;
  gl_PointSize = px + 1.;
  vSoft = px;
  ink(length(p));
  float light = smoothstep(0., .1, s) * smoothstep(1., .85, s) * uLinks * mix(.5, 1.5, position.z);
  vLight = mix(mix(cHot, cAccent, sat(uLinks * 1.6 - .3)), cHot, step(.8, position.w) * .5) * light;
}
`;

const SPARK_FRAGMENT = /* glsl */ `
in vec3 vLight;
in float vSoft;
out vec4 frag;
void main() { frag = vec4(vLight * sat(vSoft * .5 - length(gl_PointCoord - .5) * (vSoft + 1.) + .5), 0.); }
`;

export function createAgents(shared: CoreUniforms) {
  const orbits = new AgentOrbits();
  const node = new Float32Array(AGENT_SLOTS * 4);
  const status = new Float32Array(AGENT_SLOTS * 4);
  const extra = new Float32Array(AGENT_SLOTS * 3);
  const attributes = [node, status, extra].map((array) => new InstancedBufferAttribute(array, array.length / AGENT_SLOTS).setUsage(DynamicDrawUsage));
  const attach = (geometry: ReturnType<typeof stripGeometry>) => {
    geometry.setAttribute("aNode", attributes[0]);
    geometry.setAttribute("aStatus", attributes[1]);
    geometry.setAttribute("aExtra", attributes[2]);
    geometry.instanceCount = 0;
    return geometry;
  };
  const linkShape = attach(stripGeometry(40));
  const nodeShape = attach(stripGeometry(1));
  const links = new Mesh(linkShape, createMaterial(shared, LINK_VERTEX, LINK_FRAGMENT));
  const nodes = new Mesh(nodeShape, createMaterial(shared, NODE_VERTEX, NODE_FRAGMENT));

  const orbitShape = stripGeometry(200);
  const orbitData = new Float32Array(ORBITS.length * 4);
  const orbitAttribute = new InstancedBufferAttribute(orbitData, 4).setUsage(DynamicDrawUsage);
  orbitShape.setAttribute("aOrbit", orbitAttribute);
  orbitShape.setAttribute("aLean", new InstancedBufferAttribute(Float32Array.from(ORBITS, (orbit) => orbit.incline), 1));
  orbitShape.instanceCount = ORBITS.length;
  const tracks = new Mesh(orbitShape, createMaterial(shared, ORBIT_VERTEX, ORBIT_FRAGMENT));

  const next = random(0x59a7);
  const sparkShape = new BufferGeometry();
  sparkShape.setAttribute("position", new BufferAttribute(Float32Array.from({ length: SPARKS * 4 }, next), 4));
  const sparkUniforms = {
    ...shared,
    uTargets: { value: Array.from({ length: AGENT_SLOTS }, () => new Vector4()) },
    uTargetCount: { value: 0 },
  };
  const sparks = new Points(sparkShape, createMaterial(sparkUniforms, SPARK_VERTEX, SPARK_FRAGMENT));

  const object = new Group();
  for (const part of [tracks, links, sparks, nodes]) {
    part.frustumCulled = false;
    object.add(part);
  }
  const point = new Vector3();
  const trackLight = ORBITS.map(() => 0);

  return {
    object,
    set(agents: readonly RendererAgent[], rest: number) {
      orbits.set(agents, rest);
    },
    get count() { return orbits.nodes.length; },
    update({ dt, drift, look, uniforms, halfWidth, unit, hover }: FrameInfo) {
      // Leave room for a name beside the outermost node.
      const fit = Math.min(1, (halfWidth - 110 / unit) / WIDEST);
      orbits.step(dt, (0.35 + look.ringSpeed * 0.9) * drift, hover, fit);
      let running = 0;
      const { nodes: list } = orbits;
      for (let i = 0; i < list.length; i++) {
        const { x, y, z, presence: shown, random: rnd, running: run, paused, error, idle, hover: near, bundle } = list[i];
        const o = i * 4;
        node[o] = x; node[o + 1] = y; node[o + 2] = z; node[o + 3] = shown * look.crew;
        status[o] = run; status[o + 1] = paused; status[o + 2] = error; status[o + 3] = idle;
        extra[i * 3] = rnd; extra[i * 3 + 1] = near; extra[i * 3 + 2] = bundle ? 1 : 0;
        if (run > 0.5) sparkUniforms.uTargets.value[running++].set(x, y, z, rnd);
      }
      sparkUniforms.uTargetCount.value = running;
      linkShape.instanceCount = nodeShape.instanceCount = list.length;
      for (const attribute of attributes) attribute.needsUpdate = true;
      for (let i = 0, o = 0; i < ORBITS.length; i++, o += 4) {
        let used = 0;
        for (let k = 0; k < list.length; k++) if (list[k].orbit === i) { used = look.crew; break; }
        trackLight[i] += (used - trackLight[i]) * Math.min(1, dt * 3);
        orbitData[o] = ORBITS[i].radius * fit;
        orbitData[o + 1] = ORBITS[i].stretch;
        orbitData[o + 2] = ORBITS[i].azimuth;
        orbitData[o + 3] = trackLight[i];
      }
      orbitAttribute.needsUpdate = true;
    },
    /** Screen positions for the names: x, y (CSS px), nearness, radius (CSS px). */
    anchors(out: Float32Array, { camera, width, height, uniforms }: FrameInfo) {
      const { nodes: list } = orbits;
      for (let i = 0; i < list.length; i++) {
        const { x, y, z } = list[i];
        point.set(x, y, z).project(camera);
        const o = i * ANCHOR_STRIDE;
        out[o] = (point.x * 0.5 + 0.5) * width;
        out[o + 1] = (0.5 - point.y * 0.5) * height;
        out[o + 2] = Math.min(1, Math.max(0, (z + 1.6) / 3.2));
        const scale = uniforms.uDist.value / Math.max(0.1, camera.position.distanceTo(list[i] as unknown as Vector3));
        out[o + 3] = NODE_PX * scale * Math.max(1, height / 1080);
      }
      return list.length;
    },
  } satisfies Layer & Record<string, unknown>;
}
