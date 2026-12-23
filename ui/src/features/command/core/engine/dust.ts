import { BufferAttribute, BufferGeometry, Points } from "three";
import type { Layer } from "./engine";
import { createMaterial, random, type CoreUniforms } from "./shared";

/** Sparse motes far in front of and behind the core: scale, depth and parallax. */

const MOTES = 900;

const VERTEX = /* glsl */ `
uniform mat4 viewMatrix, projectionMatrix;
in vec4 position;
out vec3 vLight;
out float vSoft;
void main() {
  vec3 p = (position.xyz - .5) * vec3(13., 7., 9.) + vec3(0., 0., -1.2);
  p += .16 * vec3(sin(uPh0.x + position.w * 50.), sin(uPh1.y + position.w * 70.), sin(uPh2.z + position.w * 30.));
  vec4 view = viewMatrix * vec4(p, 1.);
  gl_Position = projectionMatrix * view;
  float px = .0075 * uView.z * uDist / -view.z * mix(.5, 1.5, position.w * position.w);
  // Thin-lens blur, focused on the core.
  float blur = abs(p.z) * 1.05 * uView.w * mix(.35, 1., position.w);
  float d = max(px + blur, 1.2);
  gl_PointSize = d + 1.;
  vSoft = d;
  float light = (px * px) / (d * d) * mix(.6, 2.4, fract(position.w * 9.1));
  light *= .7 + .3 * sin(uPh3.x + position.w * 90.);
  light *= smoothstep(1.0, 2.2, length(p.xy)) * .75 + .25;
  ink(length(p));
  vLight = mix(mix(cDeep, cBase, .55), cAccent, step(.93, fract(position.w * 23.7)) * .8) * light * (.35 + .65 * min(1., uEnergy));
}
`;

const FRAGMENT = /* glsl */ `
in vec3 vLight;
in float vSoft;
out vec4 frag;
void main() {
  float r = length(gl_PointCoord - .5) * (vSoft + 1.);
  float a = sat(vSoft * .5 - r + .5) * mix(1., .72 + .45 * sq(r / (vSoft * .5)), step(4., vSoft));
  frag = vec4(vLight * a, 0.);
}
`;

export function createDust(shared: CoreUniforms): Layer {
  const next = random(0xd057);
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(Float32Array.from({ length: MOTES * 4 }, next), 4));
  const points = new Points(geometry, createMaterial(shared, VERTEX, FRAGMENT));
  points.frustumCulled = false;
  return { object: points };
}
