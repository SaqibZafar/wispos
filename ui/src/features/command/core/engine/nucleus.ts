import { Mesh, PlaneGeometry } from "three";
import type { Layer } from "./engine";
import { createMaterial, LINES, type CoreUniforms } from "./shared";

/** The light at the very centre: an instrument iris for Jarvis, a molten fissure for Ultron. */

const HALF = 0.42;

const VERTEX = /* glsl */ `
uniform mat4 viewMatrix, projectionMatrix;
in vec3 position;
in vec2 uv;
out vec2 vAt;
void main() {
  float size = ${HALF} * (1. + uOpen * .55 + uVortex * .25) * uScale;
  vAt = (uv * 2. - 1.) * ${HALF};
  vec4 view = viewMatrix * vec4(0., 0., 0., 1.);
  view.xy += position.xy * size;
  gl_Position = projectionMatrix * view;
}
`;

const FRAGMENT = /* glsl */ `
${LINES}
in vec2 vAt;
out vec4 frag;

float px;

vec2 iris(vec2 p) {
  float r = length(p), a = atan(p.y, p.x);
  float pa = px / max(r, .01);
  float pulse = 1. + uBeat * .5 + uVoice * 1.1 + uMic * .6;
  float light = 2.6 * exp(-sq(r / .021)) + .34 * exp(-r / .042) * pulse;
  float hot = exp(-r / .05);
  // Fine blades, longer where there is sound.
  float n = 72., cell = (a + uSpin * .5) / TAU * n, id = floor(cell + .5);
  float reach = .022 + .030 * hash1(mod(id, n)) + (uVoice + uMic) * .05 * hash1(mod(id, n) + 3.);
  float blade = line((cell - id) * TAU / n * r, .0011, px);
  light += blade * edge(r - .092, px) * edge(.096 + reach - r, px) * .8;
  light += line(r - .082, .0014, px) * 1.1;
  // Two counter-turning broken rings.
  float turn = fract(a / TAU + uClock * .05);
  light += line(r - .186, .0045, px) * edge(abs(turn - .5) * TAU * r - .13, px) * .55;
  turn = fract(a / TAU * 3. - uClock * .11);
  float arc = line(r - .216, .0016, px) * edge(turn - .18, pa);
  light += arc * .9;
  hot += arc * uAccentShare;
  return vec2(light, hot);
}

vec2 fissure(vec2 p) {
  p = rot(p, -.20);
  // The crack runs in straight, displaced splinters.
  float step_ = floor(p.y * 21.);
  float shift = (hash1(step_ + 7.) - .5) * .034;
  float next_ = (hash1(step_ + 8.) - .5) * .034;
  float x = p.x - mix(shift, next_, fract(p.y * 21.)) * smoothstep(.0, .12, abs(p.y));
  float pulse = 1. + uBeat * 1.3 + uVoice * 1.4 + uMic * .6;
  float tall = .20 * (1. + uVoice * .35);
  float taper = sat(1. - abs(p.y) / tall);
  float width = .0045 + .015 * taper * taper * pulse;
  float light = 2.3 * exp(-sq(x / width)) * taper + .5 * exp(-abs(x) / .035) * taper * taper * pulse;
  float hot = exp(-abs(x) / .02) * taper;
  // Broken diamonds around it.
  float d = abs(p.x) * 1.5 + abs(p.y) * .8;
  float side = mod(floor(atan(p.y, p.x) / TAU * 8. + uClock * .16), 8.);
  float ring = line(d - .135 - .012 * hash1(side), .0020, px * 1.5) * step(.32, hash1(side + 2.));
  side = mod(floor(atan(p.y, p.x) / TAU * 13. - uClock * .221), 13.);
  ring += line(d - .205 - .03 * hash1(side + 4.), .0048, px * 1.5) * step(.62, hash1(side + 9.)) * .8;
  light += ring;
  return vec2(light, hot + ring * .5);
}

void main() {
  px = length(vec2(dFdx(vAt.x), dFdy(vAt.x)));
  vec2 seen = vec2(0.);
  if (uEase < 1.) seen += iris(vAt) * (1. - uEase);
  if (uEase > 0.) seen += fissure(vAt) * uEase;
  float edge_ = smoothstep(${HALF}, ${HALF} * .6, length(vAt));
  ink(0.);
  vec3 color = mix(cBase, cHot, sat(seen.y * 1.4));
  color = mix(color, mix(cHot, cAccent, .65), sat(seen.y - .55) * 1.6 * mix(uAccentShare, 1., uEase));
  color = mix(color, uAlarm, uAlert * .9);
  frag = vec4(color * seen.x * uNucleus * edge_, 0.);
}
`;

/** `size` above 1 keeps the light visible when the whole core is only a few pixels wide. */
export function createNucleus(shared: CoreUniforms, size = 1): Layer {
  const mesh = new Mesh(new PlaneGeometry(2 * size, 2 * size), createMaterial(shared, VERTEX, FRAGMENT));
  mesh.frustumCulled = false;
  return { object: mesh };
}
