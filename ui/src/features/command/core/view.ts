import type { CoreLevels } from "../contract";
import { serve } from "./engine/serve";
import type { AgentLabels } from "./labels";
import type { CoreDebug, CoreLook, CoreSize, CoreStats, FromRenderer, RendererAgent, ToRenderer } from "./protocol";

/** Something that draws the core: the worker, the page itself, or the 2D orb. */
interface Driver {
  canvas: HTMLCanvasElement;
  post(message: ToRenderer, transfer?: Transferable[]): void;
  stop(): void;
}

type Mode = "worker" | "page" | "orb";

const MAX_PIXELS = 2560 * 1440;
/** Names move by whole pixels, so more than about 70 placements a second would show nothing new. */
const NAMES_MS = 12;
/** Context losses within a minute before the 2D orb takes over for good. */
const MAX_LOSSES = 3;

export interface CoreViewOptions {
  host: HTMLElement;
  look: CoreLook;
  getLevels: () => CoreLevels;
  labels: AgentLabels | null;
  debug?: CoreDebug;
  onStats?: (stats: CoreStats, gpu: string) => void;
  /** Tests and the preview start from a chosen renderer. */
  mode?: Mode;
}

/**
 * Owns the canvas and whatever draws on it. Created once per mount and driven
 * by plain calls, so nothing here goes through React.
 */
export class CoreView {
  private driver: Driver | null = null;
  private mode: Mode;
  private look: CoreLook;
  private agents: readonly RendererAgent[] = [];
  private rest = 0;
  private gpu = "";
  private losses: number[] = [];
  private visible = false;
  private running = false;
  private started = false;
  private frame = 0;
  private restart = 0;
  private size: CoreSize = { width: 0, height: 0, pixelRatio: 1 };
  private pointer: { x: number; y: number } | null = null;
  private pointerMoved = false;
  private quiet = false;
  /** Newest positions for the names, until a page frame puts them in place. */
  private anchors: Float32Array | null = null;
  private anchorCount = 0;
  private placed = 0;
  private readonly input = { type: "input" as const, mic: 0, voice: 0, px: 0, py: 0, hover: -1, spent: [] as Float32Array[] };
  private readonly transfer: Transferable[] = [];
  private readonly ended = new AbortController();

  constructor(private readonly options: CoreViewOptions) {
    this.look = options.look;
    this.mode = options.mode ?? (supportsWorker() ? "worker" : "page");
    this.measure();
    this.watch();
  }

  setLook(look: CoreLook) {
    this.look = { ...look, reducedMotion: this.look.reducedMotion };
    this.driver?.post({ type: "look", look: this.look });
  }

  setAgents(agents: readonly RendererAgent[], rest: number) {
    this.agents = agents.map(({ id, status }) => ({ id, status }));
    this.rest = rest;
    this.driver?.post({ type: "agents", agents: this.agents, rest });
  }

  dispose() {
    this.ended.abort();
    this.running = false;
    cancelAnimationFrame(this.frame);
    clearTimeout(this.restart);
    this.driver?.stop();
    this.driver = null;
  }

  // ------------------------------------------------------------- renderers

  private startIn(ms: number) {
    clearTimeout(this.restart);
    this.restart = window.setTimeout(() => void this.start(), ms);
  }

  /** A fresh canvas every time: one that lost its context, or went to a worker, cannot be reused. */
  private async start() {
    this.driver?.stop();
    this.driver = null;
    this.anchors = null;
    this.input.spent.length = 0;
    this.quiet = false;
    const { mode } = this;
    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    canvas.className = "command-core__canvas";
    let driver: Driver;
    try {
      driver = mode === "worker" ? this.startWorker(canvas) : await this.startOnPage(canvas, mode);
    } catch {
      this.fallBack();
      return;
    }
    if (this.ended.signal.aborted) { driver.stop(); return; }
    this.driver = driver;
    this.options.host.prepend(canvas);
    driver.post({ type: "init", canvas, size: this.size, look: this.look });
    driver.post({ type: "agents", agents: this.agents, rest: this.rest });
    driver.post({ type: "run", running: this.running });
  }

  private startWorker(canvas: HTMLCanvasElement): Driver {
    const worker = new Worker(new URL("./core.worker.ts", import.meta.url), {
      type: "module",
      name: this.options.debug ? JSON.stringify(this.options.debug) : "",
    });
    const offscreen = canvas.transferControlToOffscreen();
    worker.onmessage = (event: MessageEvent<FromRenderer>) => this.receive(event.data, canvas);
    worker.onerror = () => { if (this.driver?.canvas === canvas) this.fallBack(); };
    return {
      canvas,
      post: (message, transfer = []) => {
        if (message.type === "init") worker.postMessage({ ...message, canvas: offscreen }, [offscreen]);
        else worker.postMessage(message, transfer);
      },
      stop: () => {
        canvas.remove();
        // The worker frees its GPU memory and closes itself; this is only for one that hangs.
        const giveUp = setTimeout(() => worker.terminate(), 1000);
        worker.onmessage = (event: MessageEvent<FromRenderer>) => {
          if (event.data.type !== "disposed") return;
          clearTimeout(giveUp);
          worker.terminate();
        };
        worker.postMessage({ type: "dispose" } satisfies ToRenderer);
      },
    };
  }

  private async startOnPage(canvas: HTMLCanvasElement, mode: Mode): Promise<Driver> {
    const Renderer = mode === "page" ? (await import("./engine/engine")).CoreEngine : (await import("./fallback-orb")).FallbackOrb;
    const receive = serve({
      emit: (message) => this.receive(message, canvas),
      requestFrame: (callback) => requestAnimationFrame(callback),
      cancelFrame: (handle) => cancelAnimationFrame(handle),
      debug: this.options.debug,
    }, (options) => new Renderer(options));
    return {
      canvas,
      post: (message) => receive(message),
      stop: () => { canvas.remove(); receive({ type: "dispose" }); },
    };
  }

  private fallBack() {
    if (this.ended.signal.aborted || this.mode === "orb") return;
    this.mode = this.mode === "worker" ? "page" : "orb";
    this.startIn(0);
  }

  private receive(message: FromRenderer, canvas: HTMLCanvasElement) {
    if (this.driver?.canvas !== canvas) return;
    switch (message.type) {
      case "ready":
        this.gpu = message.gpu;
        canvas.dataset.ready = "";
        return;
      case "anchors":
        if (this.anchors) this.input.spent.push(this.anchors);
        this.anchors = message.anchors;
        this.anchorCount = message.count;
        return;
      case "stats":
        this.options.onStats?.(message.stats, this.gpu);
        return;
      case "failed":
        this.fallBack();
        return;
      case "lost": {
        const now = performance.now();
        this.losses = [...this.losses.filter((at) => now - at < 60_000), now];
        if (this.losses.length >= MAX_LOSSES) this.mode = "orb";
        this.startIn(400);
      }
    }
  }

  // ----------------------------------------------------------- environment

  private watch() {
    const { host } = this.options;
    const { signal } = this.ended;
    // Test environments have no layout and none of these; there the core stays a list of names.
    if (typeof ResizeObserver !== "function" || typeof IntersectionObserver !== "function" || typeof window.matchMedia !== "function") return;
    const resize = new ResizeObserver(() => this.resized());
    resize.observe(host);
    const seen = new IntersectionObserver((entries) => {
      this.visible = entries[entries.length - 1].isIntersecting;
      this.refreshRunning();
    });
    seen.observe(host);
    signal.addEventListener("abort", () => { resize.disconnect(); seen.disconnect(); });
    document.addEventListener("visibilitychange", () => this.refreshRunning(), { signal });

    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    this.look = { ...this.look, reducedMotion: still.matches };
    still.addEventListener("change", () => {
      this.look = { ...this.look, reducedMotion: still.matches };
      this.driver?.post({ type: "look", look: this.look });
    }, { signal });
    this.watchPixelRatio();

    if (this.look.mini) return;
    window.addEventListener("pointermove", (event) => {
      this.pointer ??= { x: 0, y: 0 };
      this.pointer.x = event.clientX;
      this.pointer.y = event.clientY;
      this.pointerMoved = true;
    }, { passive: true, signal });
  }

  /** Moving to a display with another scale changes no CSS size, so it needs its own signal. */
  private watchPixelRatio() {
    const { signal } = this.ended;
    if (signal.aborted) return;
    window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
      .addEventListener("change", () => { this.resized(); this.watchPixelRatio(); }, { once: true, signal });
  }

  private resized() {
    if (this.measure()) this.driver?.post({ type: "size", size: this.size });
    this.refreshRunning();
  }

  /** True when there is a new, drawable size. */
  private measure(): boolean {
    const { clientWidth: width, clientHeight: height } = this.options.host;
    const limit = Math.sqrt(MAX_PIXELS / Math.max(1, width * height));
    const pixelRatio = Math.min(window.devicePixelRatio || 1, this.look.mini ? 3 : 2, limit);
    const { size } = this;
    if (size.width === width && size.height === height && size.pixelRatio === pixelRatio) return false;
    this.size = { width, height, pixelRatio };
    return width > 0 && height > 0;
  }

  private refreshRunning() {
    const running = !this.ended.signal.aborted && this.visible && !document.hidden && this.size.width > 0 && this.size.height > 0;
    if (running === this.running) return;
    this.running = running;
    // A worker and GPU memory are only worth it once there is something to see. This also
    // spares strict mode's discarded first mount from starting one.
    if (running && !this.started) { this.started = true; this.startIn(0); }
    this.driver?.post({ type: "run", running });
    cancelAnimationFrame(this.frame);
    if (running) this.frame = requestAnimationFrame(this.tick);
  }

  private readonly tick = (now: number) => {
    this.frame = requestAnimationFrame(this.tick);
    const { input, transfer } = this;
    const { labels, host, getLevels } = this.options;
    if (this.anchors && now - this.placed > NAMES_MS) {
      this.placed = now;
      labels?.place(this.anchors, this.anchorCount);
      input.spent.push(this.anchors);
      this.anchors = null;
    }
    const levels = getLevels();
    input.mic = levels.mic;
    input.voice = levels.voice;
    input.hover = labels?.hovered ?? -1;
    if (this.pointer && this.pointerMoved) {
      this.pointerMoved = false;
      const box = host.getBoundingClientRect();
      input.px = clamp(((this.pointer.x - box.left) / box.width) * 2 - 1);
      input.py = clamp(1 - ((this.pointer.y - box.top) / box.height) * 2);
      this.quiet = false;
    }
    // Nothing new to say: stay silent instead of waking the worker.
    const quiet = input.mic === 0 && input.voice === 0 && input.hover < 0 && input.spent.length === 0;
    if (quiet && this.quiet) return;
    this.quiet = quiet;
    transfer.length = 0;
    for (const buffer of input.spent) transfer.push(buffer.buffer as ArrayBuffer);
    this.driver?.post(input, transfer);
    input.spent.length = 0;
  };
}

const clamp = (value: number) => Math.min(1.2, Math.max(-1.2, value));

function supportsWorker() {
  return typeof Worker !== "undefined" && typeof OffscreenCanvas !== "undefined"
    && "transferControlToOffscreen" in HTMLCanvasElement.prototype;
}
