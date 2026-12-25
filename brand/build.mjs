// Writes every picture file of the WispOS sign from the one drawing in packages/shared/src/wispos-mark.ts.
//
//   node brand/build.mjs            write the files
//   node brand/build.mjs --check    only say which files no longer match the drawing
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import {
  WISPOS_LOCKUP, WISPOS_MARK_LIGHT, WISPOS_MARK_PATHS, WISPOS_MARK_SMALL_PATHS, WISPOS_MARK_WAVE, WISPOS_WORDMARK,
} from "../packages/shared/src/wispos-mark.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sharp = createRequire(path.join(ROOT, "server", "package.json"))("sharp");
const CHECK = process.argv.includes("--check");

const INK = "#e4f0f5";
const NIGHT = ["#0d1a26", "#03070b"];

/* ── Drawing ─────────────────────────────────────────────────────────── */

const svg = (viewBox, body, attributes = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"${attributes}>${body}</svg>\n`;
const paths = (list, fill) => list.map((d) => `<path fill="${fill}" d="${d}"/>`).join("");
const stops = (list) => list.map(([offset, colour, opacity]) =>
  `<stop offset="${offset}" stop-color="${colour}"${opacity === undefined ? "" : ` stop-opacity="${opacity}"`}/>`).join("");
const upright = (id, from, to, list) =>
  `<linearGradient id="${id}" x1="0" y1="${from}" x2="0" y2="${to}" gradientUnits="userSpaceOnUse">${stops(list)}</linearGradient>`;
const round = (id, cx, cy, r, list) =>
  `<radialGradient id="${id}" cx="${cx}" cy="${cy}" r="${r}" gradientUnits="userSpaceOnUse">${stops(list)}</radialGradient>`;

/** The lit sign on its 24 unit field: white ice above the wave, deep blue below, the cut glowing between them. */
const LIT_DEFS =
  round("cut", 12, 12.6, 10, [[0, "#309cff", 0.55], [0.6, "#1b6dff", 0.18], [1, "#1b6dff", 0]]) +
  upright("above", 2, 14, [[0, "#fff"], [0.45, "#cdf4ff"], [1, "#74dbff"]]) +
  upright("below", 11.6, 22, [[0, "#c2f1ff"], [0.36, "#5fc9ff"], [1, "#1c62f2"]]);
const LIT = `<circle cx="12" cy="12" r="10" fill="url(#cut)"/>` +
  `<path fill="url(#above)" d="${WISPOS_MARK_PATHS[0]}"/><path fill="url(#below)" d="${WISPOS_MARK_PATHS[1]}"/>`;
const placed = (cx, cy, size, body) => {
  const scale = size / 24;
  return `<g transform="translate(${+(cx - 12 * scale).toFixed(3)} ${+(cy - 12 * scale).toFixed(3)}) scale(${+scale.toFixed(5)})">${body}</g>`;
};

/** The app icon for 40 pixels and more. `corner` 0 fills the whole square, for systems that cut their own shape. */
function icon(corner = 112) {
  const ground = `width="512" height="512"${corner ? ` rx="${corner}"` : ""}`;
  return svg("0 0 512 512",
    `<defs>${upright("night", 0, 512, [[0, NIGHT[0]], [1, NIGHT[1]]])}` +
    `${round("halo", 256, 264, 262, [[0, "#309cff", 0.5], [0.6, "#2a86ff", 0.22], [1, "#2a86ff", 0]])}${LIT_DEFS}</defs>` +
    `<rect ${ground} fill="url(#night)"/><rect ${ground} fill="url(#halo)"/>${placed(256, 256, 384, LIT)}`);
}

/** The app icon for up to 32 pixels: flat ground, wider wave, edges on whole pixels at 16, 24 and 32. */
const smallIcon = (ground = "#070d13", from = INK, to = "#6fdcff") => svg("0 0 512 512",
  `<defs>${upright("light", 2, 22, [[0, from], [1, to]])}</defs><rect width="512" height="512" rx="112" fill="${ground}"/>` +
  placed(256, 256, 460.8, paths(WISPOS_MARK_SMALL_PATHS, "url(#light)")));

/**
 * The sign in motion: the wave enters the light at the left and leaves it at the right.
 * `hold` is the part of each round in which the finished sign stands still.
 */
function moving({ fill, seconds, hold = 0, extraDefs = "", extraStyle = "" }) {
  const length = 85.717, enter = (100 - 21.875) / 2 * (1 - hold), stay = enter + hold * 100, leave = hold ? 97 : 78.125;
  const at = (percent, dash, offset, opacity, easing = "") =>
    `${percent}%{stroke-dasharray:${dash} ${length};stroke-dashoffset:${offset};opacity:${opacity}${easing && `;animation-timing-function:${easing}`}}`;
  return {
    style: "@keyframes wave{" + at(0, 0, -length, 1, "cubic-bezier(.455,.03,.515,.955)") + at(enter, length, 0, 1, hold ? "linear" : "cubic-bezier(.55,.055,.675,.19)") +
      (hold ? at(stay, length, 0, 1, "cubic-bezier(.55,.055,.675,.19)") : "") + at(leave, 0, 0, 1) + at(leave + 0.1, 0, 0, 0) + at(100, 0, 0, 0) +
      `}.wave{animation:wave ${seconds}s linear infinite}${extraStyle}@media (prefers-reduced-motion:reduce){*{animation:none!important}}`,
    defs: `<mask id="cutout" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path fill="#fff" d="M0 0h24v24H0z"/>` +
      `<path class="wave" pathLength="${length}" fill="none" stroke="#000" stroke-width="${WISPOS_MARK_WAVE.width}" stroke-linecap="round" d="${WISPOS_MARK_WAVE.d}"/></mask>${extraDefs}`,
    body: `<circle cx="${WISPOS_MARK_LIGHT.cx}" cy="${WISPOS_MARK_LIGHT.cy}" r="${WISPOS_MARK_LIGHT.r}" fill="${fill}" mask="url(#cutout)"/>`,
  };
}

const lockup = (sign, name) => svg(WISPOS_LOCKUP.viewBox,
  `${paths(WISPOS_MARK_PATHS, sign)}<path transform="${WISPOS_LOCKUP.wordmarkTransform}" fill="${name}" d="${WISPOS_WORDMARK.d}"/>`,
  ` width="${Math.round(32 * WISPOS_LOCKUP.aspect)}" height="32" role="img" aria-label="WispOS"`);
/** The name alone with its middle at cx and its baseline at y, its capitals `cap` units tall. */
const name = (cx, y, cap, fill) => {
  const scale = cap / WISPOS_WORDMARK.capHeight;
  return `<path transform="translate(${+(cx - WISPOS_WORDMARK.width * scale / 2).toFixed(2)} ${y}) scale(${+scale.toFixed(5)})" fill="${fill}" d="${WISPOS_WORDMARK.d}"/>`;
};

/* ── File formats ────────────────────────────────────────────────────── */

const png = (drawing, width, height = width, { opaque } = {}) => {
  let picture = sharp(Buffer.from(drawing), { density: 288 }).resize(width, height);
  if (opaque) picture = picture.flatten({ background: opaque });
  return picture.png({ compressionLevel: 9 }).toBuffer();
};
/** Uncompressed 32 bit pictures up to 128 pixels and PNG above, which every Windows program and tool can read. */
async function ico(sizes, draw = (size) => (size <= 32 ? smallIcon() : icon())) {
  const images = await Promise.all(sizes.map(async (size) => {
    const drawing = draw(size);
    if (size > 128) return png(drawing, size);
    const rgba = await sharp(Buffer.from(drawing), { density: 288 }).resize(size, size).ensureAlpha().raw().toBuffer();
    const maskRow = Math.ceil(size / 32) * 4;
    const out = Buffer.alloc(40 + size * size * 4 + maskRow * size);
    out.writeUInt32LE(40, 0); out.writeInt32LE(size, 4); out.writeInt32LE(size * 2, 8);
    out.writeUInt16LE(1, 12); out.writeUInt16LE(32, 14); out.writeUInt32LE(size * size * 4 + maskRow * size, 20);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const from = ((size - 1 - y) * size + x) * 4, to = 40 + (y * size + x) * 4;
      out[to] = rgba[from + 2]; out[to + 1] = rgba[from + 1]; out[to + 2] = rgba[from]; out[to + 3] = rgba[from + 3];
      if (rgba[from + 3] === 0) out[40 + size * size * 4 + y * maskRow + (x >> 3)] |= 0x80 >> (x & 7);
    }
    return out;
  }));
  const head = Buffer.alloc(6 + images.length * 16);
  head.writeUInt16LE(1, 2); head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach((image, index) => {
    const at = 6 + index * 16, size = sizes[index] % 256;
    head[at] = size; head[at + 1] = size;
    head.writeUInt16LE(1, at + 4); head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(image.length, at + 8); head.writeUInt32LE(offset, at + 12);
    offset += image.length;
  });
  return Buffer.concat([head, ...images]);
}
/** The plain 24 bit bitmap the Windows installer asks for. */
async function bmp(drawing, width, height) {
  const rgb = await sharp(Buffer.from(drawing), { density: 288 }).resize(width, height).flatten({ background: "#fff" }).removeAlpha().raw().toBuffer();
  const row = Math.ceil(width * 3 / 4) * 4, out = Buffer.alloc(54 + row * height);
  out.write("BM", 0); out.writeUInt32LE(out.length, 2); out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14); out.writeInt32LE(width, 18); out.writeInt32LE(height, 22);
  out.writeUInt16LE(1, 26); out.writeUInt16LE(24, 28); out.writeUInt32LE(row * height, 34);
  out.writeInt32LE(2835, 38); out.writeInt32LE(2835, 42);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const from = ((height - 1 - y) * width + x) * 3, to = 54 + y * row + x * 3;
    out[to] = rgb[from + 2]; out[to + 1] = rgb[from + 1]; out[to + 2] = rgb[from];
  }
  return out;
}

/* ── The files ───────────────────────────────────────────────────────── */

const night = (width, height, cx, cy, r, strength = 0.42) =>
  `<defs>${upright("night", 0, height, [[0, NIGHT[0]], [1, NIGHT[1]]])}` +
  `${round("halo", cx, cy, r, [[0, "#309cff", strength], [0.55, "#2a86ff", strength * 0.36], [1, "#2a86ff", 0]])}${LIT_DEFS}</defs>` +
  `<rect width="${width}" height="${height}" fill="url(#night)"/><rect width="${width}" height="${height}" fill="url(#halo)"/>`;

const thinking = moving({ fill: "#fff", seconds: 1 });
const start = moving({
  fill: "url(#lit)", seconds: 3, hold: 0.4,
  extraDefs: upright("lit", 2, 22, [[0, "#fff"], [0.4, "#b9efff"], [0.62, "#6bd2ff"], [1, "#1c62f2"]]) +
    round("halo", 210, 96, 230, [[0, "#309cff", 0.46], [0.42, "#2a86ff", 0.16], [1, "#2a86ff", 0]]),
  extraStyle: "@keyframes breathe{50%{opacity:.62}}.halo{animation:breathe 3s ease-in-out infinite}",
});
const sidebar = svg("0 0 164 314", `${night(164, 314, 82, 128, 150)}${placed(82, 122, 104, LIT)}${name(82, 212, 14, INK)}`);
const avatar = (ground, sign, { defs = "", shape = `<rect width="512" height="512" rx="64" fill="${ground}"/>` } = {}) =>
  svg("0 0 512 512", defs + shape + placed(256, 256, 384, paths(WISPOS_MARK_PATHS, sign)), ` width="512" height="512"`);
const slope = (from, to) => `<defs><linearGradient id="ground" x1="0" y1="0" x2="1" y2="1">${stops([[0, from], [1, to]])}</linearGradient></defs>`;
const avatars = {
  dark: avatar("#070d13", INK),
  "dark-circle": avatar("#070d13", INK, { shape: '<circle cx="256" cy="256" r="256" fill="#070d13"/>' }),
  light: avatar("#fff", "#18181b", { shape: '<rect x="4" y="4" width="504" height="504" rx="60" fill="#fff" stroke="#e4e4e7" stroke-width="8"/>' }),
  zinc: avatar("#3f3f46", "#fafafa"),
  "gradient-cool": avatar("url(#ground)", "#fff", { defs: slope("#1b6dff", "#35c3f0") }),
  "gradient-warm": avatar("url(#ground)", "#fff", { defs: slope("#c8261a", "#ffb85c") }),
};
const pinkIcon = smallIcon("#2b0a1c", "#ffe9f4", "#f472b6");
const ALL_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];

const files = {
  // Browser tab, home screen, link previews
  "ui/public/favicon.svg": smallIcon(),
  "ui/public/favicon.ico": () => ico([16, 32, 48]),
  "ui/public/favicon-16x16.png": () => png(smallIcon(), 16),
  "ui/public/favicon-32x32.png": () => png(smallIcon(), 32),
  "ui/public/apple-touch-icon.png": () => png(icon(0), 180, 180, { opaque: NIGHT[1] }),
  "ui/public/android-chrome-192x192.png": () => png(icon(), 192),
  "ui/public/android-chrome-512x512.png": () => png(icon(), 512),
  "ui/public/android-chrome-maskable-512x512.png": () => png(icon(0), 512, 512, { opaque: NIGHT[1] }),
  "ui/public/og-card.png": () => png(svg("0 0 1200 630", `${night(1200, 630, 600, 262, 560)}${placed(600, 252, 336, LIT)}${name(600, 524, 58, INK)}`), 1200, 630, { opaque: NIGHT[1] }),
  // A development copy in a git worktree wears pink, so that nobody takes it for the real one
  "ui/public/worktree-favicon.svg": pinkIcon,
  "ui/public/worktree-favicon.ico": () => ico([16, 32], () => pinkIcon),
  "ui/public/worktree-favicon-16x16.png": () => png(pinkIcon, 16),
  "ui/public/worktree-favicon-32x32.png": () => png(pinkIcon, 32),
  // In the app
  "ui/public/wispos-sign.svg": svg("0 0 24 24", paths(WISPOS_MARK_PATHS, "#000")),
  "ui/public/paperclip-thinking.svg": svg("0 0 24 24", `<style>${thinking.style}</style><defs>${thinking.defs}</defs>${thinking.body}`, ` width="16" height="16"`),
  "ui/src/components/artifacts/v1/assets/empty-brand.svg":
    svg("0 0 480 320", `<rect width="480" height="320" fill="#f5f5f4"/>${placed(240, 160, 132, paths(WISPOS_MARK_PATHS, "#242424"))}`, ` width="480" height="320"`),
  // The desktop app: program, windows, start picture, installer
  "desktop/build/icon.ico": () => ico(ALL_SIZES),
  "desktop/build/icon.png": () => png(icon(), 512),
  "desktop/build/installerSidebar.bmp": () => bmp(sidebar, 164, 314),
  "desktop/build/uninstallerSidebar.bmp": () => bmp(sidebar, 164, 314),
  "desktop/build/installerHeader.bmp": () => bmp(svg("0 0 150 57",
    `<rect width="150" height="57" fill="#fff"/><g transform="translate(24 14.5) scale(1.17)">${lockup("#1b6dff", "#0c161e").replace(/<svg[^>]*>/, '<g transform="translate(-2 0)">').replace("</svg>", "</g>")}</g>`), 150, 57),
  "desktop/src/icon.ico": () => ico(ALL_SIZES),
  "desktop/src/start.svg": svg("0 0 420 260",
    `<style>${start.style}</style><defs>${start.defs}</defs><rect class="halo" width="420" height="260" fill="url(#halo)"/>${placed(210, 96, 116, start.body)}${name(210, 192, 18.5, INK)}`),
  // Documentation
  "docs/favicon.svg": smallIcon(),
  "docs/images/logo-dark.svg": lockup("#6fdcff", "#e4e4e7"),
  "docs/images/logo-light.svg": lockup("#1b6dff", "#18181b"),
  "doc/assets/wispos/logo-dark.svg": lockup("#6fdcff", INK),
  "doc/assets/wispos/logo-light.svg": lockup("#1b6dff", "#0c161e"),
  "doc/assets/wispos/icon.png": () => png(icon(), 512),
  ...Object.fromEntries(Object.entries(avatars).flatMap(([key, drawing]) => [
    [`doc/assets/avatars/${key}.svg`, drawing],
    [`doc/assets/avatars/${key}.png`, () => png(drawing, 512)],
  ])),
};

/**
 * The bytes of a PNG, ICO or BMP file differ a little between versions of sharp.
 * So the check does not draw them again: this file says what they were made from,
 * and what each of them was then.
 */
const RECORD = "brand/pictures.json";
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const madeFrom = sha256(["packages/shared/src/wispos-mark.ts", "brand/build.mjs"]
  .map((file) => fs.readFileSync(path.join(ROOT, file), "utf8").replaceAll("\r\n", "\n")).join("\n"));
const record = CHECK && fs.existsSync(path.join(ROOT, RECORD)) ? JSON.parse(fs.readFileSync(path.join(ROOT, RECORD), "utf8")) : { pictures: {} };

const stale = CHECK && record.madeFrom !== madeFrom ? [RECORD] : [];
await Promise.all(Object.entries(files).map(async ([file, content]) => {
  const target = path.join(ROOT, file);
  if (CHECK) {
    const now = fs.existsSync(target) ? fs.readFileSync(target) : null;
    if (now === null || (typeof content === "string" ? now.toString("utf8") !== content : sha256(now) !== record.pictures[file])) stale.push(file);
    return;
  }
  const made = typeof content === "string" ? content : await content();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, made);
  if (typeof content !== "string") record.pictures[file] = sha256(made);
}));
if (!CHECK) {
  const pictures = Object.fromEntries(Object.entries(record.pictures).sort(([a], [b]) => (a < b ? -1 : 1)));
  fs.writeFileSync(path.join(ROOT, RECORD), `${JSON.stringify({ madeFrom, pictures }, null, 2)}\n`);
}
if (CHECK && stale.length) {
  console.error(`These files no longer match packages/shared/src/wispos-mark.ts. Run node brand/build.mjs:\n  ${stale.sort().join("\n  ")}`);
  process.exitCode = 1;
} else {
  console.log(CHECK ? `${Object.keys(files).length} files match the drawing.` : `Wrote ${Object.keys(files).length} files.`);
}
