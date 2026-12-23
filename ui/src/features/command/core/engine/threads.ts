import { InstancedBufferAttribute, Mesh } from "three";
import { BODY, createMaterial, LINES, random, type CoreUniforms } from "./shared";
import { RIBBON, stripGeometry } from "./strands";

const VERTEX = /* glsl */ `
${BODY}
${RIBBON}
in vec3 position;
in vec4 aLine; // height on the sheet, sheet, random, brightness
out vec3 vLight;
out vec2 vAcross;

vec3 onSheet(float around, float m, out float crease) {
  float a = around * TAU;
  vec3 n = vec3(sqrt(1. - aLine.x * aLine.x) * vec2(cos(a), sin(a)), aLine.x).xzy;
  return body(sheet(n, aLine.y, m, crease), aLine.z, m);
}

void main() {
  float m = smoothstep(0., 1., sat(uMorph * 1.8 - aLine.z * .8));
  float crease, unused;
  vec3 here = onSheet(position.x, m, crease);
  vec3 ahead = onSheet(position.x + .0012, m, unused);

  float halfPx = uView.w * .55 + 1.;
  gl_Position = ribbon(here, ahead, position.y, halfPx + 1.);
  vAcross = vec2(position.y * (halfPx + 1.), halfPx - 1.);

  float run = fract(position.x * 2. + aLine.z * 9. - uPulse * .16);
  float spark = exp(-run * 9.) * step(.55, fract(aLine.z * 17.));
  float light = (.06 + .44 * crease * crease + .26 * spark) * aLine.w * form(here) * mix(1., .5, m);
  light *= uEnergy * (1. - uVortex * .82) * (1. + uBeat * .4 + uVoice * .8);
  ink(length(here));
  vec3 color = mix(cDeep, cBase, sat(.35 + crease));
  color = mix(color, cHot, sat(smoothstep(.55, 1.05, crease) * .8 + spark * .6));
  color = mix(color, cAccent, step(1. - uAccentShare * .16, aLine.z) * mix(.9, .2, m));
  color = mix(color, uAlarm, alarmAt(length(here)));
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

/** Continuous threads woven through the same folds as the particles. */
export function createThreads(shared: CoreUniforms, total: number, segments: number) {
  const next = random(0x7a2d);
  const lines = new Float32Array(total * 4);
  const counts = [0, 0, 0];
  for (let i = 0; i < total; i++) {
    const sheet = i % 7 < 4 ? 0 : i % 7 < 6 ? 1 : 2;
    // Even spacing for any prefix of the list, so quality can drop lines quietly.
    const height = ((0.5 + counts[sheet]++ * 0.6180339887498949) % 1) * 1.92 - 0.96;
    lines.set([height, [0, 1.6, 3.2][sheet], next(), [1, 0.72, 0.8][sheet]], i * 4);
  }
  const geometry = stripGeometry(segments);
  geometry.setAttribute("aLine", new InstancedBufferAttribute(lines, 4));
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
