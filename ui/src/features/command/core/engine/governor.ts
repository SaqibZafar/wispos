import type { CoreQuality } from "../../contract";

/** Fixed settings sit on the same 0..1 scale that `auto` moves along. */
const FIXED: Record<Exclude<CoreQuality, "auto">, number> = { high: 1, balanced: 0.58, low: 0.18 };
const AUTO_START = 0.82;

/** GPU time a frame may take before `auto` backs off, ms. */
const GPU_BUDGET = 4;
/** ...or this share of the frame, because an idle GPU clocks down and every number grows. */
const GPU_SHARE = 0.45;

/** Level below which frames are limited to 60 fps. */
const SPARING = 0.3;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * Chooses how much to draw. In `auto` it watches frame and GPU time and moves
 * slowly, and everything it drives is continuous, so changes do not show.
 */
export class Governor {
  level = 1;
  private auto = false;
  private frame = 0;
  private gpu = 0;
  private late = 0;
  private calm = 0;
  /** `auto` does not climb straight back to a level that just failed. */
  private ceiling = 1;
  /** Little GPU time to be had, or little wanted: hold 60 fps instead of following a fast display. */
  sparing = false;

  setQuality(quality: CoreQuality) {
    if (quality === "auto") {
      if (!this.auto) this.level = AUTO_START;
      this.auto = true;
    } else {
      this.auto = false;
      this.level = FIXED[quality];
    }
    this.sparing = this.level < SPARING;
    this.ceiling = 1;
    this.late = 0;
    this.calm = 0;
  }

  get renderScale() { return mix(0.6, 1, this.level); }
  get particleShare() { return mix(0.24, 1, this.level ** 1.25); }
  get detailShare() { return mix(0.45, 1, this.level); }
  /** Light shafts fade out first; at zero their passes are skipped. */
  get shaftShare() { return Math.min(1, Math.max(0, (this.level - 0.2) / 0.3)); }

  /**
   * @param frameMs time since the previous drawn frame
   * @param wantMs shortest time the frame was allowed to take
   */
  sample(frameMs: number, wantMs: number, gpuMs: number | null) {
    if (!this.auto || frameMs > 250) return;
    this.sparing = this.level < SPARING + (this.sparing ? 0.12 : 0);
    const dt = frameMs / 1000;
    const ease = Math.min(1, dt * 4);
    this.frame = this.frame ? mix(this.frame, frameMs, ease) : frameMs;
    if (gpuMs !== null) this.gpu = this.gpu ? mix(this.gpu, gpuMs, ease) : gpuMs;

    // Below 60 fps is always too slow, whatever the display can do.
    const slow = this.frame > Math.max(wantMs, 1000 / 60) * 1.12;
    const budget = Math.max(GPU_BUDGET, this.frame * GPU_SHARE);
    const heavy = this.gpu > budget * 1.08;
    if (slow || heavy) {
      this.calm = 0;
      this.late += dt;
      if (this.late > 0.35) {
        this.ceiling = Math.min(this.ceiling, Math.max(0.1, this.level - 0.04));
        const excess = Math.max(this.gpu / budget, slow ? this.frame / Math.max(wantMs, 1000 / 60) : 0) - 1;
        this.level = Math.max(0, this.level - Math.min(1.2, 0.12 + excess * 0.5) * dt);
      }
      return;
    }
    this.late = Math.max(0, this.late - dt * 2);
    this.calm += dt;
    if (this.calm > 8) this.ceiling = Math.min(1, this.ceiling + dt * 0.03);
    const roomy = this.gpu === 0 || this.gpu < budget * 0.8;
    if (this.calm > 2.5 && roomy && this.level < this.ceiling) {
      this.level = Math.min(this.ceiling, this.level + dt * 0.03);
    }
  }
}
