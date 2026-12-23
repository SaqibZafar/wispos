import { DynamicDrawUsage, InstancedBufferAttribute, Mesh } from "three";
import type { FrameInfo, Layer } from "./engine";
import { smootherstep } from "./looks";
import { BODY, createMaterial, LINES, type CoreUniforms } from "./shared";
import { stripGeometry } from "./strands";

/** Patterns drawn along a ring. The numbers are shared with the shader. */
const enum Kind { Hairline, Ticks, Segments, Dots, Bars, Arcs, Hatch, Wave, Brackets, Band }

interface RingLook {
  radius: number;
  /** Half the band width. */
  half: number;
  kind: Kind;
  count: number;
  duty: number;
  /** Degrees away from facing the viewer, and the direction it leans in. */
  incline: number;
  azimuth: number;
  /** Turns, rad/s at normal speed. */
  speed: number;
  gain: number;
  accent: number;
}

interface Ring {
  jarvis: RingLook;
  ultron: RingLook;
  /** Which of the three pieces Ultron still has. */
  hung: readonly [number, number, number];
  main?: boolean;
  /** Exists only while the alarm does. */
  warning?: boolean;
}

const ring = (radius: number, half: number, kind: Kind, count: number, duty: number, incline: number, azimuth: number, speed: number, gain: number, accent = 0): RingLook =>
  ({ radius, half, kind, count, duty, incline, azimuth, speed, gain, accent });

/** Jarvis: a precise concentric instrument. Ultron: the same rings, broken and re-hung. */
const RINGS: Ring[] = [
  { jarvis: ring(1.115, 0.015, Kind.Ticks, 180, 0, 7, 20, 0.1, 0.6), ultron: ring(1.37, 0.007, Kind.Segments, 9, 0.8, 14, 200, -0.16, 1), hung: [1, 1, 0] },
  { jarvis: ring(1.195, 0.024, Kind.Segments, 60, 0.6, 5, 80, -0.24, 0.9), ultron: ring(1.46, 0.036, Kind.Hatch, 7, 0.5, 18, 40, 0.13, 0.8), hung: [1, 0, 1] },
  { jarvis: ring(1.29, 0.004, Kind.Hairline, 2, 0, 66, 32, 0.5, 1, 0.1), ultron: ring(1.52, 0.004, Kind.Hairline, 3, 0, 58, 28, 0.42, 0.95, 0.5), hung: [1, 1, 1] },
  { jarvis: ring(1.35, 0.008, Kind.Dots, 132, 0, 72, -38, -0.16, 0.8), ultron: ring(1.6, 0.012, Kind.Segments, 8, 0.55, 65, -52, -0.24, 0.8), hung: [1, 0, 1] },
  { jarvis: ring(1.45, 0.034, Kind.Ticks, 360, 0, 3, 140, 0.045, 0.95), ultron: ring(1.58, 0.028, Kind.Ticks, 140, 0, 7, 250, 0.09, 0.9, 0.1), hung: [1, 1, 1], main: true },
  { jarvis: ring(1.535, 0.011, Kind.Arcs, 3, 0.44, 4, 200, -0.32, 0.95, 1), ultron: ring(1.70, 0.013, Kind.Arcs, 3, 0.42, 10, 120, -0.3, 1, 1), hung: [1, 1, 1] },
  { jarvis: ring(1.605, 0.012, Kind.Segments, 24, 0.34, 6, 300, 0.17, 0.62), ultron: ring(1.79, 0.010, Kind.Segments, 15, 0.36, 16, 310, 0.14, 0.8), hung: [0, 1, 1] },
  { jarvis: ring(1.72, 0.022, Kind.Brackets, 4, 0, 2, 0, -0.03, 0.5), ultron: ring(1.93, 0.028, Kind.Brackets, 5, 0, 11, 70, -0.05, 0.42), hung: [1, 1, 1] },
  { jarvis: ring(1.315, 0.030, Kind.Band, 40, 0, 5, 20, 0.05, 1.1), ultron: ring(1.45, 0.036, Kind.Band, 28, 0, 6, 20, 0.05, 1.2), hung: [1, 1, 1], warning: true },
  // Rises only while someone speaks.
  { jarvis: ring(1.075, 0.09, Kind.Bars, 168, 0, 4, 60, 0.02, 1), ultron: ring(1.2, 0.13, Kind.Bars, 84, 0, 8, 60, -0.03, 1), hung: [1, 1, 1] },
];

/** Few and bold: at 56 px a finer pattern would only be noise. */
const MINI_RINGS: Ring[] = [
  { jarvis: ring(1.17, 0.036, Kind.Segments, 26, 0.72, 0, 0, -0.24, 1.1), ultron: ring(1.22, 0.030, Kind.Segments, 9, 0.75, 0, 0, -0.2, 1), hung: [1, 0, 1] },
  { jarvis: ring(1.31, 0.034, Kind.Arcs, 2, 0.34, 0, 0, 0.3, 1.1, 1), ultron: ring(1.38, 0.036, Kind.Arcs, 3, 0.5, 0, 0, 0.26, 1.1, 1), hung: [1, 1, 1], main: true },
  { jarvis: ring(1.22, 0.05, Kind.Band, 16, 0, 0, 0, 0.1, 1.1), ultron: ring(1.30, 0.05, Kind.Band, 14, 0, 0, 0, 0.1, 1.1), hung: [1, 1, 1], warning: true },
  { jarvis: ring(1.09, 0.13, Kind.Bars, 40, 0, 0, 0, 0.02, 1), ultron: ring(1.16, 0.16, Kind.Bars, 32, 0, 0, 0, -0.03, 1), hung: [1, 1, 1] },
];

const PIECES = 3;
const WAVES = 3;
const FLOATS = 20;
const RAD = Math.PI / 180;
const TAU = Math.PI * 2;

const VERTEX = /* glsl */ `
${BODY}
in vec3 position;
in vec4 aX;     // in-plane axis, start angle
in vec4 aY;     // in-plane axis, angle covered
in vec4 aPlace; // centre, radius
in vec4 aKind;  // Jarvis pattern, Ultron pattern, Jarvis count, Ultron count
in vec4 aLook;  // half width, duty, light, packed accent + alarm * 4
out vec2 vAt;
out float vRadius;
out vec3 vWorld;
flat out vec4 vKind;
flat out vec4 vLook;
flat out vec2 vSpan;
flat out vec2 vTurn; // turn, radius of the centre line

void main() {
  float a = aX.w + position.x * aY.w;
  float turn = aPlace.z;
  float pad = 1.6 / uView.z;
  // Ultron's rings are chords, not circles.
  float sides = 7.;
  float chord = cos(PI / sides) / cos(mod(a + aKind.w, TAU / sides) - PI / sides);
  float r = aPlace.w * mix(1., chord, uEase * .8 * (1. - step(7.5, aKind.x) * step(aKind.x, 8.5))) + position.y * (aLook.x + pad);
  vec3 p = aX.xyz * cos(a + turn) * r + aY.xyz * sin(a + turn) * r;
  p.xy += aPlace.xy;
  vAt = vec2(a, position.y * (aLook.x + pad));
  vRadius = r;
  vWorld = p;
  vKind = aKind;
  vLook = aLook;
  vSpan = vec2(aX.w, aX.w + aY.w);
  vTurn = vec2(turn, aPlace.w);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
}
`;

const FRAGMENT = /* glsl */ `
${LINES}
uniform vec2 uHist[48];
in vec2 vAt;
in float vRadius;
in vec3 vWorld;
flat in vec4 vKind;
flat in vec4 vLook;
flat in vec2 vSpan;
flat in vec2 vTurn;
out vec4 frag;

float pv, pa; // one pixel, in world units, across and along the band
float fillGain = 1.;

float pattern(float kind, float count, float duty, float half_, out float hot) {
  float v = vAt.y, a = vAt.x;
  float cell = a / TAU * count;
  float width = TAU / count * vRadius;
  hot = 0.;
  if (kind < .5) {
    // Hairline with a few comets running along it.
    float run = fract(cell - uPulse * .12);
    float tail = exp(-(1. - run) * 9.);
    hot = tail;
    float head = exp(-sq((1. - run) * width / .012)) * 1.4;
    return line(v, .0021, pv) * (.38 + 1.5 * tail) + head * line(v, .009, pv);
  }
  if (kind < 1.5) {
    float id = floor(cell + .5);
    float major = 1. - min(1., mod(id, 10.));
    float mid = 1. - min(1., mod(id, 5.));
    float reach = mix(mix(.40, .64, mid), 1., major);
    reach = mix(reach, reach * mix(.4, 1.25, hash1(id)), uEase);
    float u = v + half_;
    float inside = edge(reach * 2. * half_ - u, pv) * edge(u, pv);
    float thin = line((cell - id) * width, mix(.0013, .0021, major), pa);
    float fine = smoothstep(1.5, 3., width / pa);
    hot = major * .5;
    return mix(.16, thin, fine) * inside * mix(.55, 1.1, major) + line(u, .0013, pv) * .5;
  }
  if (kind < 2.5 || (kind > 5.5 && kind < 6.5)) {
    // Blocks of random length: a neighbouring pair may fuse.
    float id = floor(cell), f = cell - id;
    float seed = vKind.z * 3.1 + vKind.w;
    float on = step(hash1(id + seed), duty);
    float left = step(.45, hash1(id * 1.7 + seed + 5.)) * step(hash1(mod(id - 1. + count, count) + seed), duty);
    float right = step(.45, hash1((id + 1.) * 1.7 + seed + 5.)) * step(hash1(mod(id + 1., count) + seed), duty);
    float gap = .005;
    float ends = max(edge(f * width - gap, pa), left) * max(edge((1. - f) * width - gap, pa), right);
    float body = on * ends * edge(half_ - abs(v), pv);
    float rim = line(abs(v) - half_ + .0015, .0015, pv);
    float u = v / half_ * .5 + .5, sort = hash1(id * 5.3 + seed);
    float awake = step(.74, hash1(id * 3.3 + seed + mod(floor(uPulse * .7 + hash1(id) * 4.), 100.)));
    // Three makes of block: a graded plate, a fine comb, a bare frame.
    float grade = (.05 + .34 * u * u) * (1. + 1.6 * awake);
    float pitch = .0125, comb = line((fract(a * vTurn.y / pitch) - .5) * pitch, .0016, pa) * smoothstep(1.6, 3., pitch / pa) * .62;
    float fill = sort < .5 ? grade : sort < .82 ? comb * (.35 + .65 * u) : .02;
    float walls = line(min(f, 1. - f) * width - gap - .0015, .0014, pa) * (1. - max(left * step(f, .5), right * step(.5, f)));
    rim = max(rim * mix(.30, 1., step(0., v)), walls * .6);
    if (kind > 5.5) {
      float slant = (a * vTurn.y + v * 1.2) / .021;
      float stripe = abs(fract(slant) - .5) * .021;
      fill = line(stripe, .0028, max(pa, pv)) * .95;
    }
    hot = fill * .8 + awake * .4;
    return body * (fill * fillGain + rim * mix(1.5, .8, fillGain));
  }
  if (kind < 3.5) {
    float id = floor(cell + .5);
    float d = length(vec2((cell - id) * width, v));
    float big = 1. - min(1., mod(id, 11.));
    float px = max(pa, pv);
    float r = half_ * mix(.42, 1., big);
    hot = big;
    return edge(r - d, px) * min(1., sq(r / (px * .6))) * mix(.55, 1.2, big);
  }
  if (kind < 4.5) {
    // Radial bars: the last half second of sound, mirrored left and right.
    float id = floor(cell);
    float across = abs(fract((id + .5) / count + vTurn.x / TAU + .25) * 2. - 1.);
    int slot = int(across * 40.);
    vec2 past = mix(uHist[slot], uHist[slot + 1], fract(across * 40.));
    float level = max(past.x * uOpen, past.y);
    float tall = level * (.42 + .75 * hash1(id * 1.31 + mod(floor(uClock * 9. + hash1(id) * 9.), 100.) * .37));
    float u = v + half_;
    float along = (fract(cell) - .5) * width;
    hot = sat(u / (half_ * 2.)) * .9;
    return line(along, width * .20, pa) * edge(tall * 2. * half_ - u, pv) * edge(u, pv) * (.25 + hot) * smoothstep(0., .06, level);
  }
  if (kind < 5.5) {
    // Long double arcs with closed ends.
    float f = fract(cell), end = min(f, duty - f) * width;
    float inside = edge(end, pa);
    float rails = line(abs(v) - half_, .0017, pv);
    float cap = line(end - .002, .002, pa) * edge(half_ - abs(v), pv);
    float core = line(v, half_ * .32, pv) * smoothstep(.0, duty, f) * .55;
    hot = core;
    return inside * (rails + core) + cap;
  }
  if (kind > 8.5) {
    // Hazard band: heavy slanted blocks between two rails.
    float slant = cell + v / half_ * .22;
    float id = floor(slant), f = slant - id;
    float block = edge(min(f, 1. - f) * width - .006, pa) * edge(half_ * .72 - abs(v), pv);
    float bright = step(.5, fract(id * .5));
    hot = mix(.05, .8, bright);
    return block * mix(.22, .95, bright) * mix(1., .7 + .3 * hash1(id), uEase) + line(abs(v) - half_ + .002, .0018, pv);
  }
  // Faint rail with corner brackets.
  float id = floor(cell + .5);
  float d = abs(cell - id) * width;
  float mark = line(d - .075, .0022, pa) * edge(half_ - abs(v), pv) + line(v - half_, .0022, pv) * edge(.075 - d, pa) * edge(d - .035, pa);
  float dot_ = edge(.006 - length(vec2(d, v)), max(pa, pv));
  hot = mark;
  return line(v + half_ * .1, .0013, pv) * .42 * edge(d - .095, pa) + mark + dot_;
}

void main() {
  pv = length(vec2(dFdx(vAt.y), dFdy(vAt.y))) + 1e-5;
  pa = length(vec2(dFdx(vAt.x), dFdy(vAt.x))) * vRadius + 1e-5;
  float accent = fract(vLook.w * .25) * 4. ;
  float alarm = floor(vLook.w * .25) / 100.;
  float light, hot;
  // Large dim areas of gold turn brown; there the outline carries the colour.
  fillGain = 1. - .8 * min(1., accent);
  if (vKind.x > 6.5 && vKind.x < 7.5) {
    // A pressure wave: sharp leading edge, soft trail.
    float u = vAt.y / vLook.x;
    float front = exp(-sq((u - .62) * 20.));
    light = (front + .16 * exp(-sq((u - .15) * 2.4))) * smoothstep(1., .75, abs(u));
    hot = front;
  } else {
    float h0 = 0., h1 = 0., l0 = 0., l1 = 0.;
    if (uEase < 1.) l0 = pattern(vKind.x, vKind.z, vLook.y, vLook.x, h0);
    if (uEase > 0.) l1 = pattern(vKind.y, vKind.w, vLook.y, vLook.x, h1);
    light = mix(l0, l1, uEase);
    hot = mix(h0, h1, uEase);
    // Ends of a broken piece.
    float end = min(vAt.x - vSpan.x, vSpan.y - vAt.x) * vRadius;
    float cut = max(uEase, step(.001, alarm));
    // Snapped, not sliced: the break is slanted and uneven.
    float snap = .014 + .5 * vAt.y * sign(vAt.x - vSpan.x - vSpan.y + vAt.x) + .012 * hash1(floor(vAt.y * 160.) + vSpan.x);
    light *= mix(1., edge(end - snap, pa), cut);
  }

  // Far side sinks into the dark, and the body hides what is behind it.
  float near = sat((vWorld.z + 1.5) / 3.);
  light *= mix(.22, 1.15, smoothstep(0., 1., near));
  float covered = (1. - smoothstep(.82, 1.0, length(vWorld.xy) / uScale)) * step(vWorld.z, 0.);
  light *= 1. - covered * .75;
  // A slow sheen travels round each band.
  float sheen = .5 + .5 * cos(vAt.x + vTurn.x - .9 + vWorld.z);
  light *= .55 + .75 * sheen * sheen;

  ink(length(vWorld));
  vec3 color = mix(cBase * .85, cHot, sat(hot) * .8);
  color = mix(color, cAccent, accent);
  // Waves and the hazard band: crimson with white-hot parts in Ultron, plain red in Jarvis.
  color = mix(color, uAlarm, alarm * mix(1., sat(hot * 1.4), uEase * step(6.5, vKind.x)));
  frag = vec4(color * light * vLook.z, 0.);
}
`;

/** Turns steady motion into steps that settle, like a ratchet. */
const ratchet = (x: number, size: number) => {
  const step = Math.floor(x / size);
  return (step + smootherstep(Math.min(1, Math.max(0, (x / size - step - 0.3) / 0.6)))) * size;
};

export function createRings(shared: CoreUniforms, mini: boolean): Layer {
  const rings = mini ? MINI_RINGS : RINGS;
  const total = rings.length * PIECES + WAVES;
  const geometry = stripGeometry(mini ? 48 : 128);
  const data = new Float32Array(total * FLOATS);
  const attributes = ["aX", "aY", "aPlace", "aKind", "aLook"].map((name, i) => {
    const attribute = new InstancedBufferAttribute(data.subarray(total * 4 * i, total * 4 * (i + 1)), 4);
    attribute.setUsage(DynamicDrawUsage);
    geometry.setAttribute(name, attribute);
    return attribute;
  });
  const [aX, aY, aPlace, aKind, aLook] = attributes.map((attribute) => attribute.array as Float32Array);
  geometry.instanceCount = total;
  const mesh = new Mesh(geometry, createMaterial(shared, VERTEX, FRAGMENT));
  mesh.frustumCulled = false;

  const turn = rings.map((_, i) => i * 1.7);
  const lean = rings.map(() => 0);
  const waves = Array.from({ length: WAVES }, () => ({ age: 9, strength: 0 }));
  let nextWave = 0;
  let lastBeat = 1;
  let lastEase = shared.uEase.value;

  const release = (strength: number) => {
    waves[nextWave].age = 0;
    waves[nextWave].strength = strength;
    nextWave = (nextWave + 1) % WAVES;
  };

  return {
    object: mesh,
    update({ dt, drift, look, uniforms }: FrameInfo) {
      const ease = uniforms.uEase.value;
      const { ringLock: lock, ringBreak, ringSpread, ringSpeed, ringGain, alert } = look;

      // Beats strong enough to be felt send out a wave.
      const beat = uniforms.uBeat.value;
      if (beat > 0.55 && lastBeat <= 0.55 && look.beat > 0.5) release(alert > 0.3 ? 1 : 0.35);
      lastBeat = beat;
      // A change of persona sends one too, as the new colours break through the surface.
      if ((ease > 0.12 && lastEase <= 0.12) || (ease < 0.2 && lastEase >= 0.2)) release(1.2);
      lastEase = ease;

      let at = 0;
      for (let i = 0; i < rings.length; i++) {
        const { jarvis: a, ultron: b, hung, main, warning } = rings[i];
        const speed = (a.speed + (b.speed - a.speed) * ease) * ringSpeed;
        // Locked rings share one pace and alternate direction.
        const drive = speed + (Math.sign(a.speed) * 0.55 * ringSpeed - speed) * lock;
        turn[i] = (turn[i] + drive * drift) % (TAU * 60);
        lean[i] = (lean[i] + (0.05 + 0.05 * (i % 3)) * ringSpeed * drift * (i % 2 ? -1 : 1)) % TAU;
        const angle = turn[i] + (ratchet(turn[i], TAU / 24) - turn[i]) * lock * 0.9;

        const incline = (a.incline + (b.incline - a.incline) * ease) * RAD * (1 - lock) + 13 * RAD * lock;
        const azimuth = ((a.azimuth + (b.azimuth - a.azimuth) * ease) * RAD + lean[i]) * (1 - lock) + 0.35 * lock;
        const half = a.half + (b.half - a.half) * ease;
        const base = (a.radius + (b.radius - a.radius) * ease) * ringSpread;
        const accent = a.accent + (b.accent - a.accent) * ease;
        const bars = a.kind === Kind.Bars;
        let light = (a.gain + (b.gain - a.gain) * ease) * (bars ? 1 : ringGain);
        if (warning) light = (a.gain + (b.gain - a.gain) * ease) * alert * (0.42 + 0.9 * beat);
        else if (!main && !bars) light *= 1 - ringBreak * 0.62;

        for (let piece = 0; piece < PIECES; piece++, at++) {
          const o = at * 4;
          // Uneven pieces; in Ultron they hang at their own radius and angle.
          const start = CUTS[piece] * TAU;
          const span = (CUTS[piece + 1] - CUTS[piece]) * TAU;
          const wild = SCATTER[(i * 5 + piece * 3) % SCATTER.length];
          const torn = main ? ringBreak * 0.6 : warning ? ringBreak : 0;
          const apart = ease * 0.05 * wild + torn * (0.06 + 0.15 * ((piece + 1) % PIECES) + 0.03 * beat);
          const twist = ease * 0.16 * wild + torn * 0.13 * (piece - 1);
          const theta = incline + ease * 0.07 * wild * (1 - lock) + torn * 0.42 * (piece - 0.7);
          const phi = azimuth + torn * piece * 1.9;
          const ct = Math.cos(theta), st = Math.sin(theta), cp = Math.cos(phi), sp = Math.sin(phi);
          aX[o] = ct + cp * cp * (1 - ct);
          aX[o + 1] = sp * cp * (1 - ct);
          aX[o + 2] = -sp * st;
          aX[o + 3] = start;
          aY[o] = sp * cp * (1 - ct);
          aY[o + 1] = ct + sp * sp * (1 - ct);
          aY[o + 2] = cp * st;
          aY[o + 3] = span * (1 - ease * 0.10 * Math.abs(wild));
          const mid = start + span / 2 + angle;
          aPlace[o] = Math.cos(mid) * apart;
          aPlace[o + 1] = Math.sin(mid) * apart;
          aPlace[o + 2] = (angle + twist) % TAU;
          aPlace[o + 3] = base;
          aKind[o] = a.kind;
          aKind[o + 1] = b.kind;
          aKind[o + 2] = a.count;
          aKind[o + 3] = b.count;
          aLook[o] = half;
          aLook[o + 1] = a.duty + (b.duty - a.duty) * ease;
          aLook[o + 2] = light * (1 - ease * (1 - hung[piece])) * (main && torn > 0.02 ? 1 + torn * (0.4 + 1.6 * beat) : 1);
          const alarm = main || warning ? alert : 0;
          aLook[o + 3] = Math.min(0.98, accent + (i === (mini ? 0 : 1) ? lock * 0.8 : 0) - alert * 0.9 * accent) + 4 * Math.round(Math.min(0.99, alarm) * 100);
        }
      }

      for (const wave of waves) {
        const o = at++ * 4;
        wave.age += dt;
        const t = wave.age / 1.5;
        const reach = 1 - (1 - Math.min(1, t)) ** 2.4;
        aX.set(FACE_X, o);
        aY.set(FACE_Y, o);
        aPlace[o] = 0; aPlace[o + 1] = 0; aPlace[o + 2] = 0;
        aPlace[o + 3] = 0.55 + reach * 1.75;
        aKind[o] = Kind.Wave; aKind[o + 1] = Kind.Wave; aKind[o + 2] = 1; aKind[o + 3] = 1;
        aLook[o] = 0.10 + reach * 0.16;
        aLook[o + 1] = 0;
        aLook[o + 2] = t < 1 ? wave.strength * 0.8 * (1 - t) ** 2 : 0;
        // Ultron's cools from white-hot to crimson on its way out.
        aLook[o + 3] = 4 * Math.round(alert * 99 * (1 - ease * Math.min(1, t * 1.5)));
      }
      for (const attribute of attributes) attribute.needsUpdate = true;
    },
  };
}

const CUTS = [0, 0.29, 0.71, 1];
const SCATTER = [0.9, -0.55, 0.3, -1, 0.7, -0.25, 1, -0.8, 0.45, 0.1, -0.65];
const FACE_X = [1, 0, 0, 0];
const FACE_Y = [0, 1, 0, TAU];
