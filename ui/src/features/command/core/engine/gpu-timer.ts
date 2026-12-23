interface TimerExtension {
  TIME_ELAPSED_EXT: number;
  GPU_DISJOINT_EXT: number;
}

interface Slot { query: WebGLQuery; label: string; busy: boolean }

/** GPU time per frame, or per pass while profiling. Results arrive a few frames late. */
export class GpuTimer {
  private readonly ext: TimerExtension | null;
  private readonly slots: Slot[] = [];
  private open: Slot | null = null;
  /** Latest complete frame, ms. */
  frameMs: number | null = null;
  readonly passes: Record<string, number> = {};
  private sum = 0;
  private count = 0;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.ext = gl.getExtension("EXT_disjoint_timer_query_webgl2") as TimerExtension | null;
    if (!this.ext) return;
    for (let i = 0; i < 24; i++) {
      const query = gl.createQuery();
      if (query) this.slots.push({ query, label: "", busy: false });
    }
  }

  begin(label: string) {
    if (!this.ext || this.open) return;
    for (const slot of this.slots) {
      if (slot.busy) continue;
      slot.label = label;
      slot.busy = true;
      this.open = slot;
      this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, slot.query);
      return;
    }
  }

  end() {
    if (!this.ext || !this.open) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.open = null;
  }

  poll() {
    if (!this.ext) return;
    const { gl } = this;
    const disjoint = gl.getParameter(this.ext.GPU_DISJOINT_EXT) as boolean;
    for (const slot of this.slots) {
      if (!slot.busy || slot === this.open || !gl.getQueryParameter(slot.query, gl.QUERY_RESULT_AVAILABLE)) continue;
      const ms = (gl.getQueryParameter(slot.query, gl.QUERY_RESULT) as number) / 1e6;
      slot.busy = false;
      if (disjoint) continue;
      if (slot.label === "frame") {
        this.frameMs = ms;
        this.sum += ms;
        this.count++;
      }
      // Other programs share the GPU and inflate single results; the floor is the real cost.
      else this.passes[slot.label] = Math.min(ms, (this.passes[slot.label] ?? ms) * 1.002);
    }
  }

  /** Mean frame time since the last call. */
  average(): number | null {
    const mean = this.count ? this.sum / this.count : null;
    this.sum = 0;
    this.count = 0;
    return mean;
  }

  dispose() {
    for (const slot of this.slots) this.gl.deleteQuery(slot.query);
    this.slots.length = 0;
  }
}
