import {
  BufferAttribute, BufferGeometry, Camera, ClampToEdgeWrapping, CustomBlending, GLSL3, HalfFloatType, LinearFilter,
  Mesh, NoBlending, OneFactor, RawShaderMaterial, RGBAFormat, Vector2, Vector3, Vector4, WebGLRenderTarget,
  type IUniform, type Texture, type WebGLRenderer,
} from "three";

const VERTEX = /* glsl */ `
in vec3 position;
out vec2 vUv;
void main() { vUv = position.xy * .5 + .5; gl_Position = vec4(position.xy, 0., 1.); }
`;

const triangle = () => {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  return geometry;
};

/** Draws one shader over a whole target. */
export class ScreenPass {
  readonly mesh: Mesh<BufferGeometry, RawShaderMaterial>;
  private readonly camera = new Camera();

  constructor(readonly uniforms: Record<string, IUniform>, fragmentShader: string, additive = false) {
    this.mesh = new Mesh(triangle(), new RawShaderMaterial({
      glslVersion: GLSL3,
      uniforms,
      vertexShader: `precision highp float;\n${VERTEX}`,
      fragmentShader: `precision highp float;\nin vec2 vUv;\nout vec4 frag;\n${fragmentShader}`,
      depthTest: false,
      depthWrite: false,
      transparent: additive,
      blending: additive ? CustomBlending : NoBlending,
      blendSrc: OneFactor,
      blendDst: OneFactor,
    }));
    this.mesh.frustumCulled = false;
  }

  draw(renderer: WebGLRenderer, target: WebGLRenderTarget | null) {
    renderer.setRenderTarget(target);
    renderer.render(this.mesh, this.camera);
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

export function lightTarget(width: number, height: number, options: { samples?: number; depth?: boolean } = {}) {
  return new WebGLRenderTarget(Math.max(1, width), Math.max(1, height), {
    type: HalfFloatType,
    format: RGBAFormat,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    wrapS: ClampToEdgeWrapping,
    wrapT: ClampToEdgeWrapping,
    generateMipmaps: false,
    depthBuffer: options.depth ?? false,
    stencilBuffer: false,
    resolveDepthBuffer: false,
    samples: options.samples ?? 0,
  });
}

// 13 taps in five overlapping boxes: wide enough that sub-pixel sparks do not flicker.
const DOWN = /* glsl */ `
uniform sampler2D tMap;
uniform vec2 uTexel, uArea;
uniform float uFirst;
vec3 tap(vec2 o) {
  vec2 at = min((vUv + o * uTexel) * uArea, uArea - uTexel * uArea * .5);
  // Clamped, so one broken pixel can never flood the picture.
  return clamp(texture(tMap, at).rgb, 0., 48.);
}
float weight(vec3 c) { return uFirst > .5 ? 1. / (1. + max(c.r, max(c.g, c.b)) * .6) : 1.; }
void main() {
  vec3 a = tap(vec2(-2., 2.)), b = tap(vec2(0., 2.)), c = tap(vec2(2., 2.));
  vec3 d = tap(vec2(-2., 0.)), e = tap(vec2(0.)), f = tap(vec2(2., 0.));
  vec3 g = tap(vec2(-2., -2.)), h = tap(vec2(0., -2.)), i = tap(vec2(2., -2.));
  vec3 j = tap(vec2(-1., 1.)), k = tap(vec2(1., 1.)), l = tap(vec2(-1.)), m = tap(vec2(1., -1.));
  vec3 mid = (j + k + l + m) * .25;
  vec3 g0 = (a + b + d + e) * .25, g1 = (b + c + e + f) * .25, g2 = (d + e + g + h) * .25, g3 = (e + f + h + i) * .25;
  float wm = weight(mid) * .5, w0 = weight(g0) * .125, w1 = weight(g1) * .125, w2 = weight(g2) * .125, w3 = weight(g3) * .125;
  vec3 light = (mid * wm + g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3) / (wm + w0 + w1 + w2 + w3);
  if (uFirst > .5) {
    // Soft knee: faint detail does not feed the haze.
    float peak = max(light.r, max(light.g, light.b));
    light *= smoothstep(0., .55, peak);
  }
  frag = vec4(max(light, 0.), 1.);
}
`;

const UP = /* glsl */ `
uniform sampler2D tMap;
uniform vec2 uTexel;
uniform float uGain;
void main() {
  vec4 o = vec4(uTexel, -uTexel.x, 0.);
  vec3 c = texture(tMap, vUv).rgb * 4.;
  c += (texture(tMap, vUv + o.xw).rgb + texture(tMap, vUv + o.zw).rgb + texture(tMap, vUv + o.wy).rgb + texture(tMap, vUv - o.wy).rgb) * 2.;
  c += texture(tMap, vUv + o.xy).rgb + texture(tMap, vUv + o.zy).rgb + texture(tMap, vUv - o.xy).rgb + texture(tMap, vUv - o.zy).rgb;
  frag = vec4(c * uGain / 16., 1.);
}
`;

// Light shafts: the bright image smeared away from the centre of the core.
const RAYS = /* glsl */ `
uniform sampler2D tMap;
uniform vec2 uCentre;
uniform float uReach, uFade, uAspect, uSource;
const int TAPS = 12;
void main() {
  vec2 step = (uCentre - vUv) * uReach / float(TAPS);
  vec2 at = vUv;
  vec3 sum = vec3(0.);
  float w = 1., total = 0.;
  for (int i = 0; i < TAPS; i++) {
    float far = length((at - uCentre) * vec2(uAspect, 1.));
    sum += texture(tMap, at).rgb * w * (1. - smoothstep(uSource * .75, uSource, far));
    total += w;
    w *= uFade;
    at += step;
  }
  // Far out the taps meet the core one by one, which would show as an edge.
  float away = length((vUv - uCentre) * vec2(uAspect, 1.)) * (1. - uReach) / uSource;
  frag = vec4(sum / total * smoothstep(1., .3, away), 1.);
}
`;

const FINAL = /* glsl */ `
#define TOE .012
uniform sampler2D tScene, tBloom, tRays;
uniform vec2 uArea, uTexel;
uniform vec4 uFrame; // width, height, time
uniform vec3 uBleed;
uniform float uBloom, uRays, uExposure, uMini;

float noise(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

void main() {
  vec2 at = min(vUv * uArea, uArea - uTexel * .5);
  vec4 scene = texture(tScene, at);
  vec3 light = scene.rgb;
  vec3 bloom = texture(tBloom, vUv).rgb;
  vec3 shafts = texture(tRays, vUv).rgb;
  light += bloom * uBloom + shafts * uRays;
  light *= uExposure;

  // Film-like shoulder; only strong light bleeds towards white.
  float peak = max(light.r, max(light.g, light.b));
  light += uBleed * peak * peak * .035 / (1. + peak * .25);
  vec3 c = 1. - exp(-light * 1.15);
  // A slight toe keeps the blacks clean.
  c = c * c * (1. + TOE) / (c + TOE);

  // Fade to nothing at the edges, so the canvas never shows its outline.
  vec2 q = abs(vUv * 2. - 1.);
  float fade = uMini < .5 ? (1. - smoothstep(.90, 1., q.x)) * (1. - smoothstep(.90, 1., q.y)) : 1. - smoothstep(.93, 1., length(q));
  c *= fade;

  c = mix(c * 12.92, 1.055 * pow(max(c, 1e-5), vec3(1. / 2.4)) - .055, step(.0031308, c));
  // Two noises make triangular dither: no banding in the dark gradients.
  vec2 cell = vUv * uFrame.xy + fract(uFrame.z) * 61.;
  float grain = noise(cell) + noise(cell + 17.7) - 1.;
  c = clamp(c + grain / 255. * step(.0005, max(c.r, max(c.g, c.b))), 0., 1.);
  // Light only adds to the page behind it; solid plates hide it.
  frag = vec4(c, max(clamp(scene.a, 0., 1.) * fade, max(c.r, max(c.g, c.b))));
}
`;

const LEVELS = 6;

/** Bloom, light shafts, tone mapping and dither. */
export class PostChain {
  private down: WebGLRenderTarget[] = [];
  private rays: WebGLRenderTarget[] = [];
  private readonly downPass = new ScreenPass(
    { tMap: { value: null }, uTexel: { value: new Vector2() }, uArea: { value: new Vector2(1, 1) }, uFirst: { value: 1 } }, DOWN);
  private readonly upPass = new ScreenPass(
    { tMap: { value: null }, uTexel: { value: new Vector2() }, uGain: { value: 1 } }, UP, true);
  private readonly raysPass = new ScreenPass(
    { tMap: { value: null }, uCentre: { value: new Vector2(0.5, 0.5) }, uReach: { value: 0.5 }, uFade: { value: 0.9 }, uAspect: { value: 1 }, uSource: { value: 1 } }, RAYS);
  readonly finalPass = new ScreenPass({
    tScene: { value: null as Texture | null }, tBloom: { value: null as Texture | null }, tRays: { value: null as Texture | null },
    uArea: { value: new Vector2(1, 1) }, uTexel: { value: new Vector2() },
    uFrame: { value: new Vector4() }, uBleed: { value: new Vector3(1, 1, 1) },
    uBloom: { value: 0.5 }, uRays: { value: 0 }, uExposure: { value: 1 }, uMini: { value: 0 },
  }, FINAL);

  get passes() { return [this.downPass, this.upPass, this.raysPass, this.finalPass]; }

  resize(width: number, height: number, mini: boolean) {
    this.disposeTargets();
    const levels = mini ? 3 : LEVELS;
    let w = width;
    let h = height;
    for (let i = 0; i < levels; i++) {
      w = Math.max(2, Math.round(w / 2));
      h = Math.max(2, Math.round(h / 2));
      this.down.push(lightTarget(w, h));
    }
    const at = Math.min(1, levels - 1);
    this.rays.push(lightTarget(this.down[at].width, this.down[at].height), lightTarget(this.down[at].width, this.down[at].height));
    this.finalPass.uniforms.uMini.value = mini ? 1 : 0;
  }

  /** `area` is the used part of the scene target, 0..1 on both axes. */
  bloom(renderer: WebGLRenderer, scene: WebGLRenderTarget, area: number, shafts: number, coreRadius: number) {
    const { uniforms: down } = this.downPass;
    let source: WebGLRenderTarget = scene;
    for (let i = 0; i < this.down.length; i++) {
      down.tMap.value = source.texture;
      const share = i === 0 ? area : 1;
      down.uTexel.value.set(1 / (source.width * share), 1 / (source.height * share));
      down.uArea.value.set(share, share);
      down.uFirst.value = i === 0 ? 1 : 0;
      this.downPass.draw(renderer, this.down[i]);
      source = this.down[i];
    }
    if (shafts > 0.01) {
      const bright = this.down[Math.min(1, this.down.length - 1)];
      const { uniforms: rays } = this.raysPass;
      rays.tMap.value = bright.texture;
      rays.uAspect.value = scene.width / scene.height;
      rays.uSource.value = coreRadius;
      rays.uReach.value = 0.62;
      rays.uFade.value = 0.93;
      this.raysPass.draw(renderer, this.rays[0]);
      rays.tMap.value = this.rays[0].texture;
      rays.uSource.value = 9;
      rays.uReach.value = 0.062;
      rays.uFade.value = 1;
      this.raysPass.draw(renderer, this.rays[1]);
    }
    const { uniforms: up } = this.upPass;
    for (let i = this.down.length - 1; i > 0; i--) {
      up.tMap.value = this.down[i].texture;
      up.uTexel.value.set(1 / this.down[i].width, 1 / this.down[i].height);
      up.uGain.value = i > 3 ? 0.8 : 0.72;
      this.upPass.draw(renderer, this.down[i - 1]);
    }
  }

  finish(renderer: WebGLRenderer, scene: WebGLRenderTarget, area: number, shafts: number) {
    const { uniforms } = this.finalPass;
    uniforms.tScene.value = scene.texture;
    uniforms.tBloom.value = this.down[0].texture;
    uniforms.tRays.value = this.rays[1].texture;
    uniforms.uArea.value.set(area, area);
    uniforms.uTexel.value.set(1 / scene.width, 1 / scene.height);
    uniforms.uRays.value = shafts > 0.01 ? shafts : 0;
    this.finalPass.draw(renderer, null);
  }

  setCentre(x: number, y: number) {
    this.raysPass.uniforms.uCentre.value.set(x, y);
  }

  private disposeTargets() {
    for (const target of this.down) target.dispose();
    for (const target of this.rays) target.dispose();
    this.down = [];
    this.rays = [];
  }

  dispose() {
    this.disposeTargets();
    for (const pass of this.passes) pass.dispose();
  }
}
