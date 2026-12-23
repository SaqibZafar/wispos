import type { CoreLevels } from "../../contract";

const QUIET_DB = -50;
const LOUD_DB = -10;
const ATTACK_MS = 30;
const RELEASE_MS = 160;

/** 0 at a quiet room, 1 at a raised voice; even steps sound even. */
export function loudness(rms: number): number {
  if (!(rms > 0)) return 0;
  return Math.min(1, Math.max(0, (20 * Math.log10(rms) - QUIET_DB) / (LOUD_DB - QUIET_DB)));
}

/** Follows one analyser. Quick to rise, slow to fall, whatever the frame rate. */
export class LevelMeter {
  private samples = new Float32Array(1_024);
  private value = 0;
  private readAt = 0;

  read(analyser: AnalyserNode | null, now: number): number {
    const elapsed = now - this.readAt;
    if (elapsed < 4) return this.value;
    this.readAt = now;
    let target = 0;
    if (analyser) {
      if (this.samples.length !== analyser.fftSize) this.samples = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(this.samples);
      let sum = 0;
      for (let index = 0; index < this.samples.length; index += 1) sum += this.samples[index]! * this.samples[index]!;
      target = loudness(Math.sqrt(sum / this.samples.length));
    } else if (this.value < 0.001) {
      this.value = 0;
      return 0;
    }
    this.value += (target - this.value) * (1 - Math.exp(-elapsed / (target > this.value ? ATTACK_MS : RELEASE_MS)));
    return this.value;
  }
}

/** Reads both levels into one reused object, so a frame allocates nothing. */
export function createLevelReader(mic: () => AnalyserNode | null, voice: () => AnalyserNode | null): () => CoreLevels {
  const micMeter = new LevelMeter();
  const voiceMeter = new LevelMeter();
  const levels: CoreLevels = { mic: 0, voice: 0 };
  return () => {
    const now = performance.now();
    levels.mic = micMeter.read(mic(), now);
    levels.voice = voiceMeter.read(voice(), now);
    return levels;
  };
}
