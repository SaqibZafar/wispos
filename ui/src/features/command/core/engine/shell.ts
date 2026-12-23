import { BufferAttribute, BufferGeometry, IcosahedronGeometry, Mesh, Vector3 } from "three";
import type { Layer } from "./engine";
import { BODY, createMaterial, LINES, random, type CoreUniforms } from "./shared";

/**
 * Ultron's armour: a cracked crystal shell of solid plates around the light.
 * It is torn open towards the viewer, and the plates near the tear are smaller,
 * hotter and looser. In Jarvis the plates are folded away inside the core.
 */

const WOUND = new Vector3(0.34, 0.12, 0.93).normalize();
const RADIUS = 1.17;

const VERTEX = /* glsl */ `
${BODY}
in vec3 position; // corner, relative to the plate centre
in vec3 aCentre;
in vec3 aNormal;
in vec3 aEdge;    // distance to each edge, or depth on the side walls
in vec4 aPlate;   // 0 outside / 1 inside / 2 side wall, random, nearness to the tear, random
out vec3 vWorld;
out vec3 vNormal;
out vec3 vEdge;
out vec3 vLocal;
flat out vec4 vPlate;

vec3 turn(vec3 p, vec3 axis, float a) {
  return p * cos(a) + cross(axis, p) * sin(a) + axis * dot(axis, p) * (1. - cos(a));
}

void main() {
  const vec3 TEAR = vec3(${WOUND.x.toFixed(5)}, ${WOUND.y.toFixed(5)}, ${WOUND.z.toFixed(5)});
  float rnd = aPlate.y, loose = aPlate.z;
  float grown = smoothstep(0., 1., sat(uMorph * 1.75 - rnd * .75));
  float apart = uShell + uVoice * .20 * (.4 + rnd) + uBeat * .09;
  vec3 out_ = normalize(aCentre);
  vec3 aside = normalize(out_ - TEAR * dot(out_, TEAR) + 1e-4);

  vec3 axis = normalize(cross(out_, vec3(rnd - .5, aPlate.w - .5, .31)) + 1e-4);
  float sway = sin(uPh3.x + rnd * 40.) * (.02 + .10 * loose);
  float blade = step(2.5, aPlate.x);
  float tumble = (apart * (loose * 1.5 + .28 * rnd) * (aPlate.w > .5 ? 1. : -1.)) * (1. - blade * .85) + sway * (1. - blade * .7);
  vec3 local = turn(position, axis, tumble) * grown;
  vec3 normal = turn(aNormal, axis, tumble);

  vec3 p = aCentre * mix(.2, 1., grown);
  p += out_ * (apart * (.07 + .42 * loose * loose + .20 * rnd * rnd) + .03 * sin(uPh3.y + rnd * 30.) * loose);
  p += aside * apart * loose * .42 * (1. - blade);
  // Blades sit retracted while the shell is sealed and stab outwards as it opens.
  p += out_ * blade * (-.26 + .52 * smoothstep(.0, .8, apart) + uBeat * .05);
  p += local;

  // Everything revolves around the tear, so the opening never turns away.
  float spin = uSpin * .35 + .5;
  p = turn(p, TEAR, spin);
  normal = turn(normal, TEAR, spin);
  float nod = sin(uPh3.z) * .09;
  p.xz = rot(p.xz, nod); normal.xz = rot(normal.xz, nod);
  p *= mix(1., uScale, .6);
  p += uShake * .03 * (vec3(hash1(rnd * 9. + floor(uClock * 24.)), hash1(rnd * 5. + floor(uClock * 24.)), 0.) - .5);

  vWorld = p;
  vNormal = normal;
  vEdge = aEdge;
  vLocal = position;
  vPlate = aPlate;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
}
`;

const FRAGMENT = /* glsl */ `
${LINES}
uniform vec3 uEye;
in vec3 vWorld;
in vec3 vNormal;
in vec3 vEdge;
in vec3 vLocal;
flat in vec4 vPlate;
out vec4 frag;

void main() {
  vec3 n = normalize(vNormal), v = normalize(uEye - vWorld);
  float rnd = vPlate.y, loose = vPlate.z;
  float r = length(vWorld);
  vec3 inward = -vWorld / r;
  ink(r);
  float fire = uHeat * (.55 + .5 * uBeat + .8 * uVoice);
  vec3 color;
  float facing = sat(abs(dot(n, v)));
  float rim = pow(1. - facing, 3.6);
  // One broad cold reflection sliding over black glass.
  // Slightly domed, so it travels across a plate instead of filling it at once.
  vec3 key = normalize(vec3(-.62, .70, .36));
  vec3 domed = normalize(n + vLocal * 1.5);
  float band = dot(reflect(-v, domed), key);
  float gloss = smoothstep(.55, 1., band) * .010 + pow(sat(band), 60.) * .075;
  vec3 skin = vec3(.0016, .0010, .0013) + vec3(1., .40, .34) * gloss * (.4 + .6 * rnd) + cBase * rim * .16;
  if (vPlate.x > 2.5) {
    // Blade: dark, edges drawn in light that dies towards the tip. Its open root stays unseen.
    if (dot(n, v) < 0.) discard;
    float d = max(0., min(vEdge.x, vEdge.y)), along = sat(vEdge.z);
    float px = length(vec2(dFdx(d), dFdy(d))) + 1e-5;
    float burn = line(d, .0016, px) * (.35 + .65 * (1. - along)) + exp(-d / .006) * .22;
    color = skin + mix(cHot, cBase, sat(along * 1.6)) * burn * fire * .9;
    float root = sat(1. - along * 2.4);
    color += (cBase * root * root * .26 + cHot * pow(root, 7.) * .8) * fire * smoothstep(.2, .8, uShell);
  } else if (vPlate.x > 1.5) {
    // Broken edge: lit from inside, dark at the skin.
    float depth = sat(vEdge.x);
    float lit = sat(dot(n, inward) * .5 + .62);
    float ember = pow(1. - depth, 2.4);
    color = mix(cBase * .55, cHot, sat(ember * 1.3 - .35) * (.3 + .7 * loose)) * (.035 + .95 * ember) * lit * fire;
  } else {
    float d = max(0., min(vEdge.x, min(vEdge.y, vEdge.z)));
    float px = length(vec2(dFdx(d), dFdy(d))) + 1e-5;
    if (vPlate.x > .5) {
      // Inside faces the light.
      float lit = sat(dot(n, inward) * .7 + .3) / (.4 + r * r * 1.5);
      float vein = sin(vLocal.x * 61. + sin(vLocal.y * 47.) * 1.4) * sin(vLocal.y * 53. + rnd * 9.);
      color = mix(cDeep, cBase, .4) * lit * (.50 + .10 * vein) * fire;
      color += mix(cBase, cHot, .35) * line(d - .003, .0018, px) * .45 * fire;
    } else {
      color = skin;
      float etched = line(d - .024, .0009, px) + .5 * line(d - .031, .0008, px) * step(.5, rnd);
      color += cBase * etched * (.09 + .12 * loose);
      // Heat gathers along edges close to the tear.
      float burn = line(d, .0022, px) + exp(-d / (.0035 + .006 * loose)) * .45;
      color += mix(cBase, cHot, sat(burn * .3 + loose * .7)) * burn * (.10 + 1.05 * loose) * fire;
    }
  }
  // Under alarm only what already glows turns white-hot.
  color = mix(color, uAlarm * color.r, uAlert * smoothstep(.12, .9, color.r) * .8);
  // Distance swallows the far wall.
  color *= mix(.42, 1.05, sat((vWorld.z + 1.2) / 2.4));
  frag = vec4(color, 1.);
}
`;

type Triangle = [Vector3, Vector3, Vector3];

/** Splits long edges again and again; plates close to the tear end up small. */
function shatter(next: () => number, coarse: number): Triangle[] {
  const source = new IcosahedronGeometry(1, 0).getAttribute("position");
  const moved = new Map<string, Vector3>();
  const corner = (i: number) => {
    const p = new Vector3().fromBufferAttribute(source, i);
    const key = p.toArray().map((value) => value.toFixed(3)).join();
    if (!moved.has(key)) moved.set(key, p.add(new Vector3(next() - 0.5, next() - 0.5, next() - 0.5).multiplyScalar(0.42)).normalize());
    return moved.get(key)!;
  };
  const queue: Triangle[] = [];
  for (let i = 0; i < source.count; i += 3) queue.push([corner(i), corner(i + 1), corner(i + 2)]);
  const plates: Triangle[] = [];
  while (queue.length) {
    const [a, b, c] = queue.pop()!;
    const middle = a.clone().add(b).add(c).normalize();
    const close = Math.max(0, middle.dot(WOUND));
    const limit = (0.86 - 0.52 * close ** 2) * (0.72 + 0.62 * next()) * coarse;
    const lengths = [a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)];
    const longest = Math.max(...lengths);
    if (longest < limit) { plates.push([a, b, c]); continue; }
    const [p, q, r] = lengths[0] === longest ? [a, b, c] : lengths[1] === longest ? [b, c, a] : [c, a, b];
    const cut = p.clone().lerp(q, 0.34 + next() * 0.32).normalize();
    queue.push([p, cut, r], [cut, q, r]);
  }
  return plates;
}

interface Blade { angle: number; back: number; length: number; width: number }

/** A crown of long splinters: two uneven clusters, so the outline is never round. */
function blades(next: () => number): Blade[] {
  const out: Blade[] = [];
  const cluster = (from: number, to: number, count: number, longest: number) => {
    for (let i = 0; i < count; i++) {
      const t = (i + 0.5) / count;
      const swell = Math.sin(t * Math.PI) ** 0.7;
      out.push({
        angle: from + (to - from) * t + (next() - 0.5) * 0.10,
        back: -0.10 - next() * 0.42,
        length: longest * (0.38 + 0.62 * swell) * (0.75 + next() * 0.35),
        width: 0.022 + 0.034 * next() * (0.5 + swell),
      });
    }
  };
  cluster(1.75, 3.15, 9, 0.78);
  cluster(-1.15, -0.15, 7, 0.56);
  cluster(0.45, 1.0, 3, 0.34);
  cluster(3.7, 4.4, 4, 0.40);
  return out;
}

/** Same crystal as `silhouette` in the shader, for fixed corners. */
function onCrystal(dir: Vector3): Vector3 {
  const facet = 1 / (Math.abs(dir.x) + Math.abs(dir.y) * 0.74 + Math.abs(dir.z));
  const p = dir.clone().multiplyScalar(RADIUS * (0.42 + 0.60 * facet));
  p.y *= 1.04 - 0.1 * dir.y;
  p.x += 0.07 * p.y;
  return p;
}

export function createShell(shared: CoreUniforms, mini: boolean): Layer {
  const next = random(0xb1ade);
  const position: number[] = [], centre: number[] = [], normal: number[] = [], edge: number[] = [], plate: number[] = [];

  for (const triangle of shatter(next, mini ? 1.7 : 1)) {
    const middle = triangle[0].clone().add(triangle[1]).add(triangle[2]).normalize();
    const near = middle.dot(WOUND);
    if (near > 0.93 || (near > 0.80 && next() < 0.62) || next() < 0.05) continue;
    const loose = Math.min(1, Math.max(0, (near - 0.30) / 0.62));
    const corners = triangle.map(onCrystal);
    const c = corners[0].clone().add(corners[1]).add(corners[2]).divideScalar(3);
    const n = corners[1].clone().sub(corners[0]).cross(corners[2].clone().sub(corners[0])).normalize();
    if (n.dot(c) < 0) { n.negate(); corners.reverse(); }
    // Shrink towards the incentre: an even gap along every side.
    const sides = [corners[1].distanceTo(corners[2]), corners[2].distanceTo(corners[0]), corners[0].distanceTo(corners[1])];
    const around = sides[0] + sides[1] + sides[2];
    const incentre = new Vector3();
    corners.forEach((p, i) => incentre.addScaledVector(p, sides[i] / around));
    const area = corners[1].clone().sub(corners[0]).cross(corners[2].clone().sub(corners[0])).length() / 2;
    const inradius = (2 * area) / around;
    const gap = 0.008 + 0.012 * next();
    if (inradius < gap * 2.2) continue;
    const shrink = 1 - gap / inradius;
    const outer = corners.map((p) => p.clone().sub(incentre).multiplyScalar(shrink).add(incentre).sub(c));
    const thick = 0.035 + 0.055 * next();
    // Under-cut, so the walls show from the front.
    const inner = outer.map((p) => p.clone().multiplyScalar(0.9).addScaledVector(n, -thick));
    const height = outer.map((_, i) => {
      const [p, q, r] = [outer[(i + 1) % 3], outer[(i + 2) % 3], outer[i]];
      return q.clone().sub(p).cross(r.clone().sub(p)).length() / q.distanceTo(p);
    });
    const info = [next(), loose, next()];
    const put = (p: Vector3, face: number, m: Vector3, e: number[]) => {
      position.push(p.x, p.y, p.z);
      centre.push(c.x, c.y, c.z);
      normal.push(m.x, m.y, m.z);
      edge.push(e[0], e[1], e[2]);
      plate.push(face, info[0], info[1], info[2]);
    };
    const back = n.clone().negate();
    outer.forEach((p, i) => put(p, 0, n, [0, 1, 2].map((k) => (k === i ? height[i] : 0))));
    inner.forEach((p, i) => put(p, 1, back, [0, 1, 2].map((k) => (k === i ? height[i] : 0))));
    for (let i = 0; i < 3; i++) {
      const k = (i + 1) % 3;
      const m = outer[k].clone().sub(outer[i]).cross(n).normalize();
      for (const [p, e] of [[outer[i], 1], [outer[k], 1], [inner[i], 0], [inner[i], 0], [outer[k], 1], [inner[k], 0]] as const) put(p, 2, m, [e, 0, 0]);
    }
  }

  const facing = new Vector3(0, 0, 1);
  for (const blade of mini ? [] : blades(next)) {
    // Laid out around the tear axis, which the shell turns about.
    const across = new Vector3(1, 0, 0).cross(WOUND).normalize();
    const up = WOUND.clone().cross(across).normalize();
    const dir = across.clone().multiplyScalar(Math.cos(blade.angle)).addScaledVector(up, Math.sin(blade.angle)).addScaledVector(WOUND, blade.back).normalize();
    const root = onCrystal(dir).multiplyScalar(0.9);
    const side = dir.clone().cross(facing).normalize();
    const lean = dir.clone().addScaledVector(side, (next() - 0.5) * 0.36).normalize();
    const tip = lean.clone().multiplyScalar(blade.length + 0.12);
    const normal_ = side.clone().cross(lean).normalize();
    const base = [
      side.clone().multiplyScalar(blade.width), side.clone().multiplyScalar(-blade.width),
      normal_.clone().multiplyScalar(blade.width * 0.75).addScaledVector(side, (next() - 0.5) * blade.width),
    ];
    const info = [next(), 0.35 + 0.4 * next(), next()];
    for (let i = 0; i < 3; i++) {
      const p = base[i], q = base[(i + 1) % 3];
      const m = q.clone().sub(p).cross(tip.clone().sub(p)).normalize();
      if (m.dot(p.clone().add(q)) < 0) m.negate();
      const wide = p.distanceTo(q);
      for (const [at, e] of [[p, [0, wide, 0]], [q, [wide, 0, 0]], [tip, [0, 0, 1]]] as const) {
        position.push(at.x, at.y, at.z);
        centre.push(root.x, root.y, root.z);
        normal.push(m.x, m.y, m.z);
        edge.push(...e);
        plate.push(3, ...info);
      }
    }
  }

  const geometry = new BufferGeometry();
  const set = (name: string, values: number[], size: number) => geometry.setAttribute(name, new BufferAttribute(new Float32Array(values), size));
  set("position", position, 3);
  set("aCentre", centre, 3);
  set("aNormal", normal, 3);
  set("aEdge", edge, 3);
  set("aPlate", plate, 4);
  const mesh = new Mesh(geometry, createMaterial(shared, VERTEX, FRAGMENT, { depthWrite: true }));
  mesh.frustumCulled = false;
  return {
    object: mesh,
    update({ uniforms }) { mesh.visible = uniforms.uMorph.value > 0; },
  };
}
