import { DynamicDrawUsage, InstancedBufferAttribute, Mesh, Vector3 } from "three";
import { AgentOrbits, WIDEST } from "../agent-orbits";
import { ANCHOR_STRIDE, type RendererAgent } from "../protocol";
import type { FrameInfo, Layer } from "./engine";
import { AGENT_SLOTS, createMaterial, LINES, type CoreUniforms } from "./shared";
import { stripGeometry } from "./strands";

const NODE_PX = 13;

const CAMERA = /* glsl */ `
uniform mat4 viewMatrix, projectionMatrix;
`;

const COLORS = /* glsl */ `
vec3 failed() { return mix(vec3(1., .045, .03), vec3(1., .02, .05), uEase); }
float flicker(float rnd) {
  float t = floor(uClock * 11. + rnd * 50.);
  return mix(.35 + .65 * step(.38, hash1(t * 1.7 + rnd * 9.)) , .8, uCalm);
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
    vec3 live = mix(cHot, cAccent, sat(uCrewAccent * 1.4 - .3 + uEase * .35));
    float beat = .8 + .2 * sin(uClock * TAU * .8 + seed * 20.);
    // Running: solid, ringed, radiant, with a ring that runs outwards and fades.
    float gap = fract(a + uClock * .22 + seed);
    float on = edge(3.9 - r, px) * 1.5;
    on += line(r - 8.2, .62, px) * edge(gap - .16, px / (TAU * 8.));
    vec3 halo = live * exp(-round_ / 5.2) * .55 * beat;
    float ping = fract(uClock * .45 + seed * 7.);
    float wave = line(r - mix(9., 27., ping), .5, px) * sq(1. - ping) * (1. - uCalm);
    light += (mix(live, vec3(1.), .35) * on + halo + live * wave * .8) * vStatus.x;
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

/** The agents around the core. They stand free: neither a line to the core nor a ring marks their way. */
export function createAgents(shared: CoreUniforms) {
  const orbits = new AgentOrbits();
  const node = new Float32Array(AGENT_SLOTS * 4);
  const status = new Float32Array(AGENT_SLOTS * 4);
  const extra = new Float32Array(AGENT_SLOTS * 3);
  const attributes = [node, status, extra].map((array) => new InstancedBufferAttribute(array, array.length / AGENT_SLOTS).setUsage(DynamicDrawUsage));
  const nodeShape = stripGeometry(1);
  ["aNode", "aStatus", "aExtra"].forEach((name, i) => nodeShape.setAttribute(name, attributes[i]));
  nodeShape.instanceCount = 0;
  const object = new Mesh(nodeShape, createMaterial(shared, NODE_VERTEX, NODE_FRAGMENT));
  object.frustumCulled = false;
  const point = new Vector3();

  return {
    object,
    set(agents: readonly RendererAgent[], rest: number) {
      orbits.set(agents, rest);
    },
    get count() { return orbits.nodes.length; },
    update({ dt, drift, look, halfWidth, unit, hover }: FrameInfo) {
      // Leave room for a name beside the outermost node.
      const fit = Math.min(1, (halfWidth - 110 / unit) / WIDEST);
      orbits.step(dt, (0.35 + look.ringSpeed * 0.9) * drift, hover, fit);
      const { nodes: list } = orbits;
      for (let i = 0; i < list.length; i++) {
        const { x, y, z, presence: shown, random: rnd, running: run, paused, error, idle, hover: near, bundle } = list[i];
        const o = i * 4;
        node[o] = x; node[o + 1] = y; node[o + 2] = z; node[o + 3] = shown * look.crew;
        status[o] = run; status[o + 1] = paused; status[o + 2] = error; status[o + 3] = idle;
        extra[i * 3] = rnd; extra[i * 3 + 1] = near; extra[i * 3 + 2] = bundle ? 1 : 0;
      }
      nodeShape.instanceCount = list.length;
      for (const attribute of attributes) attribute.needsUpdate = true;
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
