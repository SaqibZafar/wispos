import {
  Color, LinearSRGBColorSpace, PerspectiveCamera, Scene, Vector3, WebGLRenderer, type Object3D, type WebGLRenderTarget,
} from "three";
import { ANCHOR_STRIDE, type CoreLook, type CoreSize, type RendererAgent } from "../protocol";
import { createAgents } from "./agents";
import { createDust } from "./dust";
import { Governor } from "./governor";
import { GpuTimer } from "./gpu-timer";
import { createHaze } from "./haze";
import { createLattice } from "./lattice";
import { LookBlender, lookFor, type Look } from "./looks";
import { createNucleus } from "./nucleus";
import { createParticles, FULL_PARTICLES, MINI_PARTICLES } from "./particles";
import { createPalette } from "./palette";
import { lightTarget, PostChain } from "./post";
import { createRings } from "./rings";
import type { CoreRenderer, RendererOptions } from "./serve";
import { AGENT_SLOTS, createUniforms, HISTORY, type CoreUniforms } from "./shared";
import { createShell } from "./shell";
import { createStrands } from "./strands";
import { createThreads } from "./threads";

const TAU = Math.PI * 2;
const FOV = 32;
/** Shortest frame when nothing is happening, or when the GPU is needed elsewhere. */
const CALM_FRAME = 1000 / 60;
/** Reduced motion: while something changes, and while nothing does. */
const STILL_FRAME = 1000 / 30;
const REST_FRAME = 1000 / 10;
/** While a window is being dragged larger, the old buffers are stretched until it rests. */
const RESIZE_REST = 140;

/** What a layer may read while it updates. One object, reused every frame. */
export interface FrameInfo {
  dt: number;
  /** `dt` for things that move by themselves; nearly zero under reduced motion. */
  drift: number;
  /** Seconds of drift so far. */
  time: number;
  look: Look;
  uniforms: CoreUniforms;
  camera: PerspectiveCamera;
  /** Visible world size at the depth of the core. */
  halfWidth: number;
  halfHeight: number;
  /** CSS pixels per world unit at the origin. */
  unit: number;
  width: number;
  height: number;
  mic: number;
  voice: number;
  hover: number;
}

export interface Layer {
  object: Object3D;
  update?(frame: FrameInfo): void;
  dispose?(): void;
}

export class CoreEngine implements CoreRenderer {
  private readonly renderer: WebGLRenderer;
  private readonly gl: WebGL2RenderingContext;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(FOV, 1, 0.5, 40);
  private readonly uniforms = createUniforms();
  private readonly blender: LookBlender;
  private readonly palette = createPalette(this.uniforms);
  private readonly governor = new Governor();
  private readonly timer: GpuTimer;
  private readonly post = new PostChain();
  private readonly layers: Layer[] = [];
  private readonly particles: ReturnType<typeof createParticles>;
  private readonly strands: ReturnType<typeof createStrands>;
  private readonly threads: ReturnType<typeof createThreads>;
  private readonly haze: ReturnType<typeof createHaze>;
  private readonly agents: ReturnType<typeof createAgents> | null;
  /** Buffers travel to the page and come back; three is enough for any delay. */
  private readonly anchors: Float32Array[] = Array.from({ length: 3 }, () => new Float32Array(AGENT_SLOTS * ANCHOR_STRIDE));
  private readonly anchorMessage = { type: "anchors" as const, anchors: this.anchors[0], count: 0 };
  private readonly anchorTransfer: Transferable[] = [];
  private target: WebGLRenderTarget | null = null;
  private look: CoreLook;
  private size: CoreSize;
  private resizeAt: number | null = 0;

  private handle: number | null = null;
  private running = false;
  private lost = false;
  /** When the last frame was drawn, and when the next one may be. */
  private last = 0;
  private due = 0;
  private ticked = 0;
  /** Measured refresh interval of the display, ms. */
  private refresh = 1000 / 60;
  private drawn = 0;
  private crowd = 0;
  private readonly phase = PHASE_RATES.map(() => 0);
  private beatPhase = 0;
  private historyClock = 0;
  private rawMic = 0;
  private rawVoice = 0;
  private pointerX = 0;
  private pointerY = 0;
  private viewX = 0;
  private viewY = 0;
  private hold = 0;
  private statsAt = 0;
  private statsFrames = 0;
  private statsCpu = 0;
  private statsWorst = 0;
  private readonly centre = new Vector3();
  private readonly info: FrameInfo;

  constructor(private readonly options: RendererOptions) {
    const { canvas, look, size } = options;
    const gl = (canvas as HTMLCanvasElement).getContext("webgl2", {
      alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false,
      powerPreference: "high-performance", failIfMajorPerformanceCaveat: true,
    }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error("WebGL2 is not available");
    this.gl = gl;
    this.look = look;
    this.size = size;
    canvas.addEventListener("webglcontextlost", this.onLost as EventListener);

    this.renderer = new WebGLRenderer({ canvas: canvas as HTMLCanvasElement, context: gl });
    this.renderer.outputColorSpace = LinearSRGBColorSpace;
    this.renderer.autoClear = false;
    this.renderer.setPixelRatio(1);
    this.renderer.setClearColor(new Color(0), 0);
    this.timer = new GpuTimer(gl);

    // It powers up: dark at first, then on to the state that was asked for.
    this.blender = new LookBlender(look.persona, "offline");
    this.blender.set(look.persona, look.state);
    this.uniforms.uCalm.value = look.reducedMotion ? 1 : 0;
    this.governor.setQuality(look.quality);

    this.particles = createParticles(this.uniforms, look.mini ? MINI_PARTICLES : FULL_PARTICLES);
    this.strands = createStrands(this.uniforms, look.mini ? 9 : 300);
    this.threads = createThreads(this.uniforms, look.mini ? 9 : 112, look.mini ? 96 : 240);
    this.haze = createHaze(this.uniforms);
    // Solid plates first, then light: whatever a plate covers stays dark.
    this.layers.push(createShell(this.uniforms, look.mini), this.haze);
    if (!look.mini) this.layers.push(createDust(this.uniforms), createLattice(this.uniforms));
    this.layers.push(
      this.particles, this.threads, this.strands,
      createNucleus(this.uniforms, look.mini ? 1.8 : 1), createRings(this.uniforms, look.mini),
    );
    this.agents = look.mini ? null : createAgents(this.uniforms);
    if (this.agents) this.layers.push(this.agents);
    let order = 0;
    this.layers.forEach((layer) => {
      layer.object.traverse((node) => { node.renderOrder = order++; });
      this.scene.add(layer.object);
    });
    this.post.finalPass.uniforms.uBleed = this.uniforms.uBleed;
    // Requested together, shaders are built side by side: a first start takes half the time.
    for (const part of [this.scene, this.haze.inside, ...this.post.passes.map((pass) => pass.mesh)]) this.renderer.compile(part, this.camera);

    this.info = {
      dt: 0, drift: 0, time: 0, look: this.blender.value, uniforms: this.uniforms, camera: this.camera,
      halfWidth: 1, halfHeight: 1, unit: 1, width: 1, height: 1, mic: 0, voice: 0, hover: -1,
    };
    this.resize(size);
    if (options.debug?.age) this.advance(lookFor(look.persona, look.state), options.debug.age);
  }

  get gpuName(): string {
    const ext = this.gl.getExtension("WEBGL_debug_renderer_info");
    return String(this.gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : this.gl.RENDERER));
  }

  setRunning(running: boolean) {
    if (running === this.running) return;
    this.running = running;
    if (running && !this.lost) {
      this.last = 0;
      this.handle = this.options.requestFrame(this.tick);
    } else if (this.handle !== null) {
      this.options.cancelFrame(this.handle);
      this.handle = null;
    }
  }

  setLook(look: CoreLook) {
    if (look.quality !== this.look.quality) this.governor.setQuality(look.quality);
    this.look = look;
    this.blender.set(look.persona, look.state);
  }

  setAgents(agents: readonly RendererAgent[], rest: number) {
    this.agents?.set(agents, rest);
  }

  input(mic: number, voice: number, px: number, py: number, hover: number) {
    this.rawMic = Math.min(1, Math.max(0, mic || 0));
    this.rawVoice = Math.min(1, Math.max(0, voice || 0));
    this.pointerX = px;
    this.pointerY = py;
    this.info.hover = hover;
  }

  recycle(spent: readonly Float32Array[]) {
    for (const buffer of spent) this.anchors.push(buffer);
  }

  /** The picture follows a new size at once; new buffers wait until the size settles. */
  resize(size: CoreSize) {
    this.size = size;
    this.resizeAt = this.target ? performance.now() + RESIZE_REST : 0;
    this.camera.aspect = size.width / size.height;
    this.camera.updateProjectionMatrix();
    this.info.width = size.width;
    this.info.height = size.height;
  }

  /** Steps back to make room for agents, and closer when there are none. */
  private frame(dt: number) {
    const { info, camera: { aspect }, uniforms } = this;
    const crowd = this.agents?.count ? 1 : 0;
    this.crowd = this.drawn ? this.crowd + (crowd - this.crowd) * (1 - Math.exp(-dt * 2.2)) : crowd;
    const wide = 2.05 + 0.45 * this.crowd;
    info.halfHeight = this.look.mini ? 1.45 : Math.max(wide, (wide * 1.28) / aspect);
    info.halfWidth = info.halfHeight * aspect;
    info.unit = info.height / (2 * info.halfHeight);
    uniforms.uDist.value = info.halfHeight / Math.tan((FOV * Math.PI) / 360);
  }

  private allocate() {
    this.resizeAt = null;
    const { size, look: { mini } } = this;
    const width = Math.max(2, Math.round(size.width * size.pixelRatio));
    const height = Math.max(2, Math.round(size.height * size.pixelRatio));
    if (this.target?.width === width && this.target.height === height) return;
    this.renderer.setSize(width, height, false);
    this.target?.dispose();
    this.target = lightTarget(width, height, { samples: 4, depth: true });
    this.post.resize(width, height, mini);
    this.haze.resize(width, height, mini);
  }

  dispose() {
    this.setRunning(false);
    this.running = false;
    for (const layer of this.layers) {
      layer.dispose?.();
      layer.object.traverse((node) => {
        const mesh = node as Partial<{ geometry: { dispose(): void }; material: { dispose(): void } }>;
        mesh.geometry?.dispose();
        mesh.material?.dispose();
      });
    }
    this.target?.dispose();
    this.post.dispose();
    this.timer.dispose();
    this.options.canvas.removeEventListener("webglcontextlost", this.onLost as EventListener);
    this.renderer.dispose();
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  private readonly onLost = (event: Event) => {
    event.preventDefault();
    this.lost = true;
    if (this.handle !== null) this.options.cancelFrame(this.handle);
    this.handle = null;
    this.options.emit({ type: "lost" });
  };

  /** Shortest time a frame may take, ms; 0 follows the display. */
  private get interval(): number {
    const { look, info, blender } = this;
    if (this.options.debug?.uncapped) return 0;
    if (look.reducedMotion) return blender.settling || info.mic + info.voice > 0.01 || info.hover >= 0 ? STILL_FRAME : REST_FRAME;
    return look.state === "idle" || look.state === "offline" || this.governor.sparing ? CALM_FRAME : 0;
  }

  private readonly tick = (now: number) => {
    this.handle = this.running && !this.lost ? this.options.requestFrame(this.tick) : null;
    if (this.handle === null) return;
    const gap = now - this.ticked;
    this.ticked = now;
    if (gap > 2 && gap < 40) this.refresh += (gap - this.refresh) * 0.1;

    // Frames fall on the nearest refresh and `due` keeps count, so the average is exact on any display.
    const want = this.interval;
    if (want && now < this.due - this.refresh / 2) return;
    this.due = Math.max(this.due + want, now);
    const since = now - this.last;
    this.last = now;
    const dt = Math.min(0.1, since > 0 && since < 1000 ? since / 1000 : 1 / 60);

    const started = performance.now();
    if (this.resizeAt !== null && started >= this.resizeAt) this.allocate();
    this.draw(dt, now);
    const cpu = performance.now() - started;
    this.timer.poll();
    if (this.drawn++ > 8) this.governor.sample(since, want, this.timer.frameMs);
    if (this.drawn === 1) this.options.emit({ type: "ready", gpu: this.gpuName });
    this.report(now, since, cpu);
  };

  private report(now: number, since: number, cpu: number) {
    if (!this.options.debug?.stats) return;
    this.statsFrames++;
    this.statsCpu += cpu;
    this.statsWorst = Math.max(this.statsWorst, since);
    if (now - this.statsAt < 500) return;
    const span = now - this.statsAt;
    if (this.statsAt) {
      this.options.emit({
        type: "stats",
        stats: {
          fps: (this.statsFrames * 1000) / span,
          frameMs: span / this.statsFrames,
          worstMs: this.statsWorst,
          gpuMs: this.timer.average(),
          cpuMs: this.statsCpu / this.statsFrames,
          renderScale: this.governor.renderScale,
          particles: Math.round(this.governor.particleShare * (this.look.mini ? MINI_PARTICLES : FULL_PARTICLES)),
          level: this.governor.level,
          passes: this.options.debug.passes ? { ...this.timer.passes } : null,
        },
      });
    }
    this.statsAt = now;
    this.statsFrames = 0;
    this.statsCpu = 0;
    this.statsWorst = 0;
  }

  /** Moves every running value on. Each wraps where the shaders cannot tell. */
  private advance(look: Look, seconds: number) {
    const { uniforms: u, info, phase } = this;
    info.time += seconds;
    for (let i = 0; i < PHASE_RATES.length; i++) phase[i] = wrap(phase[i] + PHASE_RATES[i] * look.flow * seconds, TAU);
    u.uPh0.value.fromArray(phase, 0);
    u.uPh1.value.fromArray(phase, 3);
    u.uPh2.value.fromArray(phase, 6);
    u.uPh3.value.fromArray(phase, 9);
    u.uClock.value = info.time % 1000;
    u.uSpin.value = wrap(u.uSpin.value + look.spin * seconds, 20 * TAU);
    u.uInflow.value = wrap(u.uInflow.value + look.inflow * seconds, 8);
    u.uPulse.value = wrap(u.uPulse.value + look.pulse * seconds, 1000);
    u.uTravel.value = wrap(u.uTravel.value + (0.55 + 0.5 * look.links) * seconds, 1000);
    this.beatPhase = wrap(this.beatPhase + look.beatRate * seconds, 1);
  }

  private animate(dt: number) {
    const { uniforms: u, blender, info } = this;
    blender.step(dt);
    const look = blender.value;
    u.uCalm.value += ((this.look.reducedMotion ? 1 : 0) - u.uCalm.value) * (1 - Math.exp(-dt * 4));
    const calm = u.uCalm.value;
    const drift = dt * (1 - 0.95 * calm);
    info.dt = dt;
    info.drift = drift;

    // Voices rise at once and fall like a struck body.
    const rise = 1 - Math.exp(-dt / 0.014);
    const fall = 1 - Math.exp(-dt / 0.17);
    info.mic += (this.rawMic - info.mic) * (this.rawMic > info.mic ? rise : fall);
    info.voice += (this.rawVoice - info.voice) * (this.rawVoice > info.voice ? rise : fall);
    this.historyClock += dt;
    const past = u.uHist.value;
    while (this.historyClock > 1 / 60) {
      this.historyClock -= 1 / 60;
      for (let i = HISTORY - 1; i > 0; i--) past[i].copy(past[i - 1]);
    }
    past[0].set(info.mic, info.voice).multiplyScalar(1 - 0.7 * calm);

    this.advance(look, drift);
    const b = this.beatPhase;
    const breath = 0.5 - 0.5 * Math.cos(b * TAU);
    const thump = strike(b) + 0.6 * strike(b - 0.22);
    const hard = Math.max(blender.ease, look.alert);
    u.uBeat.value = look.beat * (breath + (thump - breath) * hard);

    u.uMorph.value = blender.morph;
    u.uEase.value = blender.ease;
    u.uEnergy.value = look.energy;
    u.uFold.value = look.fold;
    u.uScale.value = look.scale;
    u.uOpen.value = look.open;
    u.uVortex.value = look.vortex;
    u.uScan.value = look.scan;
    u.uStrands.value = look.strands;
    u.uLattice.value = look.lattice;
    u.uNucleus.value = look.nucleus;
    u.uGlow.value = look.glow;
    u.uAccentShare.value = this.look.mini ? 0 : look.accent;
    u.uAlert.value = look.alert;
    u.uShake.value = look.shake * (1 - calm);
    // Small cores have no room for flying plates.
    u.uShell.value = look.shell * (this.look.mini ? 0.4 : 1);
    u.uHeat.value = look.shellHeat;
    u.uLinks.value = look.links;
    u.uMic.value = info.mic * (1 - 0.6 * calm);
    u.uVoice.value = info.voice * (1 - 0.6 * calm);
    this.palette.update(blender.morph, blender.ease, look);

    this.frame(dt);
    // The view holds still while an agent is pointed at, or it would slide away from the pointer.
    this.hold += ((info.hover >= 0 ? 1 : 0) - this.hold) * (1 - Math.exp(-dt * 14));
    const follow = (1 - Math.exp(-dt * 5)) * (1 - this.hold);
    this.viewX += (this.pointerX * (1 - calm) - this.viewX) * follow;
    this.viewY += (this.pointerY * (1 - calm) - this.viewY) * follow;
    const yaw = this.viewX * 0.13 + Math.sin(info.time * 0.11) * 0.035;
    const pitch = this.viewY * 0.09 + Math.sin(info.time * 0.083 + 1) * 0.02;
    const reach = u.uDist.value;
    this.camera.position.set(
      Math.sin(yaw) * Math.cos(pitch) * reach, Math.sin(pitch) * reach, Math.cos(yaw) * Math.cos(pitch) * reach);
    this.camera.lookAt(0, 0, 0);
    this.camera.updateMatrixWorld();
    u.uEye.value.copy(this.camera.position);
  }

  private draw(dt: number, now: number) {
    const { renderer, target, timer, uniforms: u, info } = this;
    if (!target) return;
    this.animate(dt);

    const area = Math.max(2, Math.round(target.height * this.governor.renderScale)) / target.height;
    const height = target.height * area;
    // Lines and nodes keep their size on screen at any resolution; the dock orb draws them as fine as it can.
    const bold = this.look.mini ? 1 : (height / info.height) * Math.max(1, info.height / 1080);
    u.uView.value.set(target.width * area, height, height / (2 * info.halfHeight), bold);
    this.particles.setCount(this.governor.particleShare * (this.look.mini ? MINI_PARTICLES : FULL_PARTICLES));
    this.strands.setShare(this.governor.detailShare);
    this.threads.setShare(this.governor.detailShare);
    for (const layer of this.layers) layer.update?.(info);

    const split = this.options.debug?.passes ?? false;
    timer.begin(split ? "haze" : "frame");
    this.haze.march(renderer, this.camera);
    if (split) { timer.end(); timer.begin("scene"); }
    target.viewport.set(0, 0, target.width * area, height);
    target.scissor.copy(target.viewport);
    target.scissorTest = true;
    renderer.setRenderTarget(target);
    renderer.clear(true, true, false);
    renderer.render(this.scene, this.camera);
    if (split) { timer.end(); timer.begin("bloom"); }

    const shafts = this.look.mini ? 0 : info.look.rays * (0.5 - 0.24 * u.uEase.value) * this.governor.shaftShare;
    this.centre.set(0, 0, 0).project(this.camera);
    this.post.setCentre(this.centre.x * 0.5 + 0.5, this.centre.y * 0.5 + 0.5);
    this.post.bloom(renderer, target, area, shafts, (1.32 * info.look.scale) / (2 * info.halfHeight));
    if (split) { timer.end(); timer.begin("final"); }

    const final = this.post.finalPass.uniforms;
    final.uFrame.value.set(target.width, target.height, (now % 1000) / 1000, 0);
    final.uBloom.value = 0.4 - 0.16 * u.uEase.value;
    this.post.finish(renderer, target, area, shafts);
    timer.end();

    if (this.agents?.count && this.anchors.length) {
      const { anchorMessage: message, anchorTransfer } = this;
      message.anchors = this.anchors.pop()!;
      message.count = this.agents.anchors(message.anchors, info);
      anchorTransfer[0] = message.anchors.buffer as ArrayBuffer;
      this.options.emit(message, anchorTransfer);
    }
  }
}

const wrap = (value: number, period: number) => ((value % period) + period) % period;

/** Hard but not instant: it peaks at 1 after about 1/30 of a beat, then rings out. */
const strike = (x: number) => (x > 0 ? 1.56 * (1 - Math.exp(-x * 60)) * Math.exp(-x * 9) : 0);

/** rad/s for each fold phase; unrelated numbers, so the motion never visibly repeats. */
const PHASE_RATES = [0.21, -0.17, 0.13, -0.19, 0.27, 0.11, 0.31, 0.23, -0.29, 0.43, 0.37, -0.33];
