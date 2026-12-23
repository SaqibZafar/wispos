/** Zero crossings of the filter on each side: enough for speech, cheap enough for an audio thread. */
const ZERO_CROSSINGS = 10;
const PHASES = 128;

/**
 * Changes the rate of a stream that arrives in pieces, with no seam between
 * them. Windowed-sinc interpolation; it allocates only when a larger piece
 * than ever before arrives. Shared by both audio worklets.
 */
export class StreamResampler {
  private readonly half: number;
  private readonly taps: number;
  private readonly kernel: Float32Array;
  private pending: Float32Array;
  private filled: number;
  private position: number;

  /** @param step input samples per output sample: 3 for 48 kHz to 16 kHz. */
  constructor(private readonly step: number) {
    // Just below the lower of the two Nyquist limits, so nothing folds back.
    const cutoff = 0.94 * Math.min(1, 1 / step);
    const reach = ZERO_CROSSINGS / cutoff;
    this.half = Math.ceil(reach);
    this.taps = this.half * 2;
    this.kernel = new Float32Array((PHASES + 1) * this.taps);
    for (let phase = 0; phase <= PHASES; phase += 1) {
      let sum = 0;
      for (let tap = 0; tap < this.taps; tap += 1) {
        const distance = tap - this.half + 1 - phase / PHASES;
        const x = Math.PI * cutoff * distance;
        const window = Math.abs(distance) < reach ? 0.5 + 0.5 * Math.cos((Math.PI * distance) / reach) : 0;
        const weight = (x === 0 ? 1 : Math.sin(x) / x) * window;
        this.kernel[phase * this.taps + tap] = weight;
        sum += weight;
      }
      for (let tap = 0; tap < this.taps; tap += 1) this.kernel[phase * this.taps + tap]! /= sum;
    }
    // Silence before the first sample, so output starts exactly with it.
    this.pending = new Float32Array(Math.max(4096, this.taps * 4));
    this.filled = this.half - 1;
    this.position = this.half - 1;
  }

  push(input: Float32Array): void {
    const consumed = Math.max(0, Math.floor(this.position) - this.half + 1);
    if (this.filled + input.length > this.pending.length) {
      const kept = this.filled - consumed;
      const target = kept + input.length > this.pending.length ? new Float32Array((kept + input.length) * 2) : this.pending;
      target.set(this.pending.subarray(consumed, this.filled));
      this.pending = target;
      this.filled = kept;
      this.position -= consumed;
    }
    this.pending.set(input, this.filled);
    this.filled += input.length;
  }

  /** Call once after the last piece, so its final samples come out too. */
  flush(): void {
    this.push(new Float32Array(this.half));
  }

  /** Output samples that can be pulled right now. */
  get available(): number {
    return Math.max(0, Math.ceil((this.filled - this.half - this.position) / this.step));
  }

  /** Fills `output` from `offset`; returns how many samples there were. */
  pull(output: Float32Array, offset: number, length: number): number {
    const { half, taps, kernel, pending, step } = this;
    let written = 0;
    while (written < length) {
      const base = Math.floor(this.position);
      if (base + half >= this.filled) break;
      const phase = (this.position - base) * PHASES;
      const row = Math.floor(phase) * taps;
      const blend = phase - Math.floor(phase);
      const first = base - half + 1;
      let sample = 0;
      for (let tap = 0; tap < taps; tap += 1) {
        const near = kernel[row + tap]!;
        sample += pending[first + tap]! * (near + (kernel[row + taps + tap]! - near) * blend);
      }
      output[offset + written] = sample;
      written += 1;
      this.position += step;
    }
    return written;
  }
}
