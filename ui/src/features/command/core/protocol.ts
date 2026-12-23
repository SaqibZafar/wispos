import type { CoreAgent, CoreQuality, CoreState, PersonaId } from "../contract";

/** Messages between the page and whatever draws the core (worker, page or 2D orb). */

export interface CoreSize {
  /** CSS pixels. */
  width: number;
  height: number;
  pixelRatio: number;
}

export interface CoreLook {
  persona: PersonaId;
  state: CoreState;
  quality: CoreQuality;
  mini: boolean;
  /** Set by the page from the system preference. */
  reducedMotion?: boolean;
}

export type AgentStatus = CoreAgent["status"];

export interface RendererAgent {
  id: string;
  status: AgentStatus;
}

/** `anchors` layout per agent: x, y (CSS px), nearness 0..1, node radius (CSS px). */
export const ANCHOR_STRIDE = 4;

export type ToRenderer =
  | { type: "init"; canvas: OffscreenCanvas | HTMLCanvasElement; size: CoreSize; look: CoreLook }
  | { type: "size"; size: CoreSize }
  | { type: "look"; look: CoreLook }
  /** `rest`: agents beyond the ones listed, drawn as one bundle. */
  | { type: "agents"; agents: readonly RendererAgent[]; rest: number }
  | { type: "run"; running: boolean }
  /** Sent every page frame. `spent` hands used anchor buffers back. */
  | { type: "input"; mic: number; voice: number; px: number; py: number; hover: number; spent: Float32Array[] }
  | { type: "dispose" };

export interface CoreStats {
  fps: number;
  /** Mean and longest time between frames, ms. */
  frameMs: number;
  worstMs: number;
  /** Mean GPU time of a frame, ms; null when the driver has no timer. */
  gpuMs: number | null;
  /** CPU time spent issuing one frame, ms. */
  cpuMs: number;
  renderScale: number;
  particles: number;
  level: number;
  passes: Record<string, number> | null;
}

export type FromRenderer =
  /** The first picture is on the canvas. */
  | { type: "ready"; gpu: string }
  | { type: "anchors"; anchors: Float32Array; count: number }
  | { type: "stats"; stats: CoreStats }
  | { type: "lost" }
  | { type: "failed"; message: string }
  | { type: "disposed" };

/** Only the standalone preview uses these. */
export interface CoreDebug {
  stats?: boolean;
  /** Time each pass separately (slower). */
  passes?: boolean;
  /** Draw as fast as possible instead of capping quiet states. */
  uncapped?: boolean;
  /** Seconds it should seem to have been running already. */
  age?: number;
}
