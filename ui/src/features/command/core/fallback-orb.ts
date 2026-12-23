import { AgentOrbits, WIDEST } from "./agent-orbits";
import { LookBlender } from "./engine/looks";
import type { CoreRenderer, RendererOptions } from "./engine/serve";
import { ANCHOR_STRIDE, type CoreLook, type CoreSize, type RendererAgent } from "./protocol";

type Rgb = readonly [number, number, number];
interface Ink { base: Rgb; hot: Rgb; accent: Rgb; alarm: Rgb }

const JARVIS: Ink = { base: [48, 156, 255], hot: [168, 230, 255], accent: [255, 198, 116], alarm: [255, 74, 58] };
const ULTRON: Ink = { base: [226, 34, 30], hot: [255, 146, 66], accent: [255, 198, 116], alarm: [255, 226, 190] };
const FAILED: Rgb = [255, 66, 58];
const WHITE: Rgb = [255, 255, 255];

const TAU = Math.PI * 2;
const FRAME = 1000 / 60;
/** Camera distance in core radii. */
const DISTANCE = 8.7;
const BARS = 96;
/** Strength of the glow from the centre outwards. */
const GLOW = [[0, 1.15], [0.03, 0.85], [0.07, 0.52], [0.13, 0.31], [0.24, 0.2], [0.5, 0.15], [0.72, 0.07], [1, 0]] as const;

const blend = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const css = (c: Rgb, alpha: number) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${Math.min(1, Math.max(0, alpha)).toFixed(3)})`;

/**
 * A plain 2D drawing of the core for computers without WebGL2. It follows the
 * same states, levels and agents, only with far less in the picture.
 */
export class FallbackOrb implements CoreRenderer {
  private readonly context: CanvasRenderingContext2D;
  private readonly blender: LookBlender;
  private readonly orbits = new AgentOrbits();
  private readonly history = new Float32Array(BARS);
  private anchors: Float32Array[] = [];
  private look: CoreLook;
  private size: CoreSize;
  private handle: number | null = null;
  private last = 0;
  private drawn = false;
  private time = 0;
  private spin = 0;
  private beat = 0;
  private level = 0;
  private target = 0;
  private hover = -1;

  constructor(private readonly options: RendererOptions) {
    const context = (options.canvas as HTMLCanvasElement).getContext("2d");
    if (!context) throw new Error("Canvas is not available");
    this.context = context;
    this.look = options.look;
    this.blender = new LookBlender(options.look.persona, "offline");
    this.blender.set(options.look.persona, options.look.state);
    this.size = options.size;
    this.resize(options.size);
  }

  resize(size: CoreSize) {
    this.size = size;
    this.options.canvas.width = Math.round(size.width * size.pixelRatio);
    this.options.canvas.height = Math.round(size.height * size.pixelRatio);
    if (this.drawn) this.draw();
  }

  setLook(look: CoreLook) {
    this.look = look;
    this.blender.set(look.persona, look.state);
  }

  setAgents(agents: readonly RendererAgent[], rest: number) {
    this.orbits.set(agents, rest);
    this.anchors = Array.from({ length: 2 }, () => new Float32Array(this.orbits.nodes.length * ANCHOR_STRIDE));
  }

  setRunning(running: boolean) {
    if (this.handle !== null) this.options.cancelFrame(this.handle);
    this.handle = running ? this.options.requestFrame(this.tick) : null;
  }

  input(mic: number, voice: number, _px: number, _py: number, hover: number) {
    this.target = Math.min(1, Math.max(mic, voice));
    this.hover = hover;
  }

  recycle() {}

  dispose() {
    this.setRunning(false);
  }

  private readonly tick = (now: number) => {
    this.handle = this.options.requestFrame(this.tick);
    const since = now - this.last;
    if (since < FRAME * 0.8) return;
    this.last = now;
    this.step(Math.min(0.1, since / 1000));
    this.draw();
    if (!this.drawn) this.options.emit({ type: "ready", gpu: "Canvas 2D" });
    this.drawn = true;
  };

  private step(dt: number) {
    this.blender.step(dt);
    const { value: look } = this.blender;
    const drift = dt * (this.look.reducedMotion ? 0.05 : 1);
    this.time += drift;
    this.spin = (this.spin + (0.12 + look.ringSpeed * 0.3) * drift) % (TAU * 40);
    this.beat = (this.beat + look.beatRate * drift) % 1;
    this.level += (this.target - this.level) * (1 - Math.exp(-dt / (this.target > this.level ? 0.014 : 0.17)));
    this.history.copyWithin(1, 0);
    this.history[0] = this.level;
    const { width, height } = this.size;
    const fit = Math.min(1, ((width / height) * this.halfHeight - (110 * 2 * this.halfHeight) / height) / WIDEST);
    this.orbits.step(dt, (0.35 + look.ringSpeed * 0.9) * drift, this.hover, fit);
  }

  private get halfHeight() {
    return this.look.mini ? 1.45 : Math.max(2.5, (3.2 * this.size.height) / this.size.width);
  }

  private draw() {
    const { context: c, blender: { value: look, ease }, size } = this;
    const unit = size.height / (2 * this.halfHeight);
    const base = blend(JARVIS.base, ULTRON.base, ease), hot = blend(JARVIS.hot, ULTRON.hot, ease);
    const accent = blend(JARVIS.accent, ULTRON.accent, ease), alarm = blend(JARVIS.alarm, ULTRON.alarm, ease);
    const warn = blend(base, alarm, look.alert);
    const power = 0.25 + 0.6 * Math.min(1.2, look.energy);
    const pulse = look.beat * (0.5 - 0.5 * Math.cos(this.beat * TAU));
    const radius = look.scale * (1 + 0.04 * pulse + 0.1 * this.level);

    c.setTransform(size.pixelRatio, 0, 0, size.pixelRatio, 0, 0);
    c.clearRect(0, 0, size.width, size.height);
    c.translate(size.width / 2, size.height / 2);
    c.globalCompositeOperation = "lighter";
    c.lineWidth = 1;

    const glow = c.createRadialGradient(0, 0, 0, 0, 0, radius * 1.5 * unit);
    const flesh = blend(base, warn, 0.8 * (1 - ease));
    for (const [at, strength] of GLOW) {
      const color = at < 0.05 ? blend(WHITE, hot, 0.4 + at * 12) : blend(hot, flesh, Math.min(1, at * 4));
      glow.addColorStop(at, css(color, strength * (power + 0.5 * this.level)));
    }
    c.fillStyle = glow;
    c.fillRect(-radius * 1.5 * unit, -radius * 1.5 * unit, radius * 3 * unit, radius * 3 * unit);

    // The body: turning meridians, flat-sided for Ultron.
    const lines = this.look.mini ? 7 : 18;
    for (let i = 0; i < lines; i++) {
      const turn = this.spin * 0.6 + (i / lines) * Math.PI;
      const squash = Math.cos(turn);
      c.strokeStyle = css(blend(base, hot, Math.abs(squash)), (0.10 + 0.22 * Math.abs(squash)) * power);
      this.loop(radius * unit, radius * unit * Math.abs(squash), 0.4 + i * 0.09 * ease, ease);
    }

    this.ring(1.16, 0.02, 1, ease, css(blend(base, warn, 0.4), 0.75 * look.ringGain), unit, look.ringBreak * 0.3);
    this.ring(1.45, look.ringBreak * 0.12, -0.6, ease, css(warn, (0.7 + 0.3 * pulse) * look.ringGain), unit, look.ringBreak);
    this.ring(1.56, 0.58, 1.7, ease, css(accent, 0.8 * look.ringGain * (1 - look.alert)), unit, 0);
    if (!this.look.mini) this.bars(css(hot, 0.8), radius * unit);
    if (this.orbits.nodes.length) this.agents(unit, base, hot, accent);
  }

  /** An ellipse that turns into a seven-sided figure as `ease` goes to 1. */
  private loop(rx: number, ry: number, lean: number, ease: number) {
    const { context: c } = this;
    c.beginPath();
    if (ease < 0.5) c.ellipse(0, 0, rx, ry, lean, 0, TAU);
    else {
      for (let k = 0; k <= 7; k++) {
        const a = (k / 7) * TAU, x = Math.cos(a) * rx, y = Math.sin(a) * ry;
        c.lineTo(x * Math.cos(lean) - y * Math.sin(lean), x * Math.sin(lean) + y * Math.cos(lean));
      }
    }
    c.stroke();
  }

  /** Three arcs with a gap between them. In an alarm they drift apart. */
  private ring(at: number, gap: number, speed: number, ease: number, style: string, unit: number, apart: number) {
    const { context: c } = this;
    c.strokeStyle = style;
    c.lineWidth = this.look.mini ? 1.5 : 2;
    for (let k = 0; k < 3; k++) {
      const from = this.spin * speed + (k / 3) * TAU + gap / 2, to = from + TAU / 3 - gap;
      const middle = (from + to) / 2, off = apart * (0.05 + 0.06 * k) * unit;
      const steps = ease < 0.5 ? 40 : 3;
      c.beginPath();
      for (let i = 0; i <= steps; i++) {
        const a = from + ((to - from) * i) / steps;
        c.lineTo(Math.cos(middle) * off + Math.cos(a) * at * unit, Math.sin(middle) * off + Math.sin(a) * at * unit);
      }
      c.stroke();
    }
    c.lineWidth = 1;
  }

  /** The last moments of sound, mirrored left and right. */
  private bars(style: string, radius: number) {
    if (this.history.every((value) => value < 0.02)) return;
    const { context: c } = this;
    c.strokeStyle = style;
    c.beginPath();
    for (let i = 0; i < BARS * 2; i++) {
      const a = -Math.PI / 2 + ((i + 0.5) / (BARS * 2)) * TAU;
      const past = this.history[Math.floor(Math.abs((((i + 0.5) / BARS) % 2) - 1) * (BARS - 1) * 0.4)];
      const x = Math.cos(a), y = Math.sin(a), from = radius * 1.04, to = from + radius * past * (0.08 + 0.16 * Math.abs(Math.sin(i * 2.4)));
      c.moveTo(x * from, y * from);
      c.lineTo(x * to, y * to);
    }
    c.stroke();
  }

  private agents(unit: number, base: Rgb, hot: Rgb, accent: Rgb) {
    const { context: c, size, orbits: { nodes } } = this;
    const out = this.anchors.pop();
    nodes.forEach((node, i) => {
      const scale = (DISTANCE / (DISTANCE - node.z)) * unit;
      const x = node.x * scale, y = -node.y * scale;
      const color = node.error > 0.5 ? FAILED : node.running > 0.5 ? accent : base;
      const light = (0.6 + 0.4 * Math.max(node.running, node.error, node.hover)) * node.presence;
      const reach = (1.12 * unit) / Math.hypot(x, y);
      c.strokeStyle = css(color, light * 0.4);
      c.setLineDash(node.paused > 0.5 ? [2, 6] : []);
      c.beginPath();
      c.moveTo(x * reach, y * reach);
      c.lineTo(x * 0.98, y * 0.98);
      c.stroke();
      c.setLineDash([]);
      c.strokeStyle = css(blend(color, hot, 0.3), light);
      c.beginPath();
      c.arc(x, y, 7, 0, TAU);
      c.stroke();
      if (node.paused < 0.5) {
        c.fillStyle = css(color, light);
        c.beginPath();
        c.arc(x, y, 3.2, 0, TAU);
        c.fill();
      }
      if (out) out.set([size.width / 2 + x, size.height / 2 + y, Math.min(1, Math.max(0, (node.z + 1.6) / 3.2)), 13], i * ANCHOR_STRIDE);
    });
    if (!out) return;
    this.options.emit({ type: "anchors", anchors: out, count: nodes.length });
    this.anchors.unshift(out);
  }
}
