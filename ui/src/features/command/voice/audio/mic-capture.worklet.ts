import { StreamResampler } from "./resampler";

// The audio thread's own globals; TypeScript has no library for them.
declare const sampleRate: number;
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

const ENGINE_RATE = 16_000;
const FRAME = 512;

/** Turns the microphone into the engine's frames: mono, 16 kHz, 512 samples, each buffer handed over. */
class MicCapture extends AudioWorkletProcessor {
  private readonly resampler = new StreamResampler(sampleRate / ENGINE_RATE);
  private mono = new Float32Array(128);
  private frame = new Float32Array(FRAME);
  private filled = 0;
  private closed = false;

  constructor() {
    super();
    this.port.onmessage = () => {
      // Push to talk was released: send the unfinished frame too, padded with silence.
      this.closed = true;
      if (this.filled) this.send();
      this.port.postMessage("flushed");
    };
  }

  private send() {
    this.port.postMessage(this.frame, [this.frame.buffer]);
    this.frame = new Float32Array(FRAME);
    this.filled = 0;
  }

  process(inputs: Float32Array[][]): boolean {
    if (this.closed) return false;
    const channels = inputs[0];
    const first = channels?.[0];
    if (!channels || !first) return true;
    if (this.mono.length !== first.length) this.mono = new Float32Array(first.length);
    this.mono.set(first);
    for (let channel = 1; channel < channels.length; channel += 1) {
      const samples = channels[channel]!;
      for (let index = 0; index < samples.length; index += 1) this.mono[index]! += samples[index]!;
    }
    if (channels.length > 1) for (let index = 0; index < this.mono.length; index += 1) this.mono[index]! /= channels.length;

    this.resampler.push(this.mono);
    for (;;) {
      this.filled += this.resampler.pull(this.frame, this.filled, FRAME - this.filled);
      if (this.filled < FRAME) return true;
      this.send();
    }
  }
}

registerProcessor("wispos-mic-capture", MicCapture);
