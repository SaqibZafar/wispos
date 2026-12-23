import {
  Data3DTexture, LinearFilter, Mesh, PlaneGeometry, RedFormat, RepeatWrapping, Scene, UnsignedByteType,
  type PerspectiveCamera, type WebGLRenderer, type WebGLRenderTarget,
} from "three";
import type { Layer } from "./engine";
import { smootherstep } from "./looks";
import { lightTarget } from "./post";
import { createMaterial, random, type CoreUniforms } from "./shared";

const REACH = 1.7;
const GRID = 48;

/** Tileable cloud noise, three octaves, 0..255. */
function cloud(): Data3DTexture {
  const next = random(0xc10d);
  const out = new Float32Array(GRID ** 3);
  for (const [cells, weight] of [[4, 0.56], [8, 0.29], [16, 0.15]] as const) {
    const lattice = Float32Array.from({ length: cells ** 3 }, next);
    const scale = cells / GRID;
    for (let z = 0, at = 0; z < GRID; z++) {
      const fz = z * scale, z0 = Math.floor(fz), tz = smootherstep(fz - z0), za = z0 * cells * cells, zb = ((z0 + 1) % cells) * cells * cells;
      for (let y = 0; y < GRID; y++) {
        const fy = y * scale, y0 = Math.floor(fy), ty = smootherstep(fy - y0), ya = y0 * cells, yb = ((y0 + 1) % cells) * cells;
        for (let x = 0; x < GRID; x++, at++) {
          const fx = x * scale, x0 = Math.floor(fx), tx = smootherstep(fx - x0), x1 = (x0 + 1) % cells;
          const a = lattice[za + ya + x0] + (lattice[za + ya + x1] - lattice[za + ya + x0]) * tx;
          const b = lattice[za + yb + x0] + (lattice[za + yb + x1] - lattice[za + yb + x0]) * tx;
          const c = lattice[zb + ya + x0] + (lattice[zb + ya + x1] - lattice[zb + ya + x0]) * tx;
          const d = lattice[zb + yb + x0] + (lattice[zb + yb + x1] - lattice[zb + yb + x0]) * tx;
          const low = a + (b - a) * ty;
          out[at] += (low + (c + (d - c) * ty - low) * tz) * weight;
        }
      }
    }
  }
  const texture = new Data3DTexture(Uint8Array.from(out, (value) => Math.round(value * 255)), GRID, GRID, GRID);
  texture.format = RedFormat;
  texture.type = UnsignedByteType;
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.wrapS = texture.wrapT = texture.wrapR = RepeatWrapping;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}

const BILLBOARD = /* glsl */ `
uniform mat4 viewMatrix, projectionMatrix;
uniform vec3 uEye;
in vec3 position;
out vec3 vAt;
void main() {
  vec4 view = viewMatrix * vec4(0., 0., 0., 1.);
  view.xy += position.xy * ${REACH};
  vAt = (vec4(view.xyz, 0.) * viewMatrix).xyz + uEye;
  gl_Position = projectionMatrix * view;
}
`;

const MARCH = /* glsl */ `
precision highp sampler3D;
uniform sampler3D tCloud;
uniform vec3 uEye;
in vec3 vAt;
out vec4 frag;

void main() {
  vec3 dir = normalize(vAt - uEye);
  float mid = -dot(uEye, dir);
  float away = dot(uEye, uEye) - mid * mid;
  const float R = 1.5;
  if (away > R * R) { frag = vec4(0.); return; }
  float half_ = sqrt(R * R - away);
  const int STEPS = 18;
  float stride = 2. * half_ / float(STEPS);
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715))));
  vec3 sum = vec3(0.);
  float veil = 1.;
  ink(0.);
  for (int i = 0; i < STEPS; i++) {
    vec3 p = uEye + dir * (mid - half_ + (float(i) + jitter) * stride);
    p /= uScale;
    float r = length(p);
    if (r > R) continue;
    // Ultron's glow is held inside facets.
    float facet = (abs(p.x) + abs(p.y) * .74 + abs(p.z)) * .78;
    float shape = mix(r, facet, uEase * .75);
    vec3 q = p;
    q.xy = rot(q.xy, uVortex * .9 / (r + .3));
    q.xz = rot(q.xz, uSpin * .7);
    vec3 drift = vec3(uPh0.x, -uPh0.x, uPh1.y) / TAU;
    float n = texture(tCloud, q * .30 + drift).r;
    n = mix(n, texture(tCloud, q * .83 - drift.yzx + n * .22).r, .42);
    float wisps = sat((n - .40) * mix(3.2, 4.6, uEase));
    float heart = exp(-shape * shape * 13.) * (.45 + .9 * n);
    float mist = sq(sat(1. - shape / 1.28)) * wisps * wisps;
    float limb = exp(-sq((shape - .97) * 7.)) * wisps * .30 * (1. - uVortex);
    float hollow = 1. - uOpen * .75 * smoothstep(.55, .95, dot(p / (r + 1e-3), vec3(.1185, .0691, .9905))) * smoothstep(.1, .5, r);
    float glow = (heart * .62 * (1. + uVoice * .9 + uBeat * .7) + mist * 1.15 + limb) * hollow;
    if (uMorph > 0. && uMorph < 1.) ink(r);
    vec3 tone = mix(cDeep * 1.5, cBase, sat(heart * 1.5 + wisps * .35));
    tone = mix(tone, cHot, sat(heart * 1.2 - .25));
    tone = mix(tone, uAlarm, alarmAt(r) * mix(1., .6, uEase));
    sum += tone * glow * veil * stride;
    veil *= exp(-mist * stride * 1.3 * uEase);
  }
  frag = vec4(sum * uGlow * .62, 0.);
}
`;

const SHOW = /* glsl */ `
uniform sampler2D tHaze;
in vec3 vAt;
out vec4 frag;
void main() { frag = vec4(texture(tHaze, gl_FragCoord.xy / uView.xy).rgb, 0.); }
`;

/** Volumetric glow, marched at quarter resolution and laid into the scene behind the near plates. */
export function createHaze(shared: CoreUniforms) {
  const uniforms = { ...shared, tCloud: { value: cloud() } };
  const plane = new PlaneGeometry(2, 2);
  const inside = new Scene();
  const march = new Mesh(plane, createMaterial(uniforms, BILLBOARD, MARCH, { depthTest: false }));
  march.frustumCulled = false;
  inside.add(march);
  const show = { ...shared, tHaze: { value: null as WebGLRenderTarget["texture"] | null } };
  const mesh = new Mesh(plane, createMaterial(show, BILLBOARD, SHOW));
  mesh.frustumCulled = false;
  let target: WebGLRenderTarget | null = null;
  return {
    object: mesh,
    inside,
    resize(width: number, height: number, mini: boolean) {
      target?.dispose();
      const share = mini ? 2 : 4;
      target = lightTarget(Math.ceil(width / share), Math.ceil(height / share));
    },
    march(renderer: WebGLRenderer, camera: PerspectiveCamera) {
      if (!target) return;
      renderer.setRenderTarget(target);
      renderer.clear(true, false, false);
      renderer.render(inside, camera);
      show.tHaze.value = target.texture;
    },
    dispose() {
      target?.dispose();
      uniforms.tCloud.value.dispose();
      march.material.dispose();
    },
  } satisfies Layer & Record<string, unknown>;
}
