import type { PlayerEvent, PlayerRequest } from "./player-protocol";
import { StreamResampler } from "./resampler";

// The audio thread's own globals; TypeScript has no library for them.
declare const sampleRate: number;
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

const FADE_OUT = Math.round(sampleRate * 0.04);
/** Audio that must be waiting before a clip starts, so a slow second chunk does not break its first word. */
const HEAD_START = Math.round(sampleRate * 0.04);
const RAMP_IN = Math.round(sampleRate * 0.002);
/** Per-sample decay after the last sample of a clip: silent within about 3 ms, without a click. */
const DECAY = Math.exp(-1 / (sampleRate * 0.0005));

interface Clip {
  key: string;
  voice: number;
  source: StreamResampler;
  started: boolean;
  /** No more audio will be added. */
  ended: boolean;
  flushed: boolean;
}

/** Plays clips one after the other, each without gaps and on the output of its own voice. */
class VoicePlayer extends AudioWorkletProcessor {
  private clips: Clip[] = [];
  /** The first clip was stopped and is fading out; the others are a new start. */
  private fading = false;
  private fadeLeft = 0;
  private ramp = RAMP_IN;
  private readonly last: number[] = [];

  constructor() {
    super();
    this.port.onmessage = (event: MessageEvent<PlayerRequest>) => this.receive(event.data);
  }

  private receive(request: PlayerRequest) {
    if (request.type === "stop") {
      const head = this.clips[0];
      this.clips = head?.started ? [head] : [];
      if (head?.started && !this.fading) {
        this.fading = true;
        this.fadeLeft = FADE_OUT;
      }
      return;
    }
    let clip = this.clips.find(({ key }) => key === request.key);
    if (!clip) {
      const audio = request.type === "audio" ? request : null;
      clip = {
        key: request.key, voice: audio?.voice ?? 0, source: new StreamResampler(audio ? (audio.sampleRate * audio.pitch) / sampleRate : 1),
        started: false, ended: false, flushed: false,
      };
      this.clips.push(clip);
    }
    if (request.type === "audio") clip.source.push(request.pcm);
    else clip.ended = true;
  }

  private tell(event: PlayerEvent) {
    this.port.postMessage(event);
  }

  private finish(clip: Clip) {
    this.clips.shift();
    this.ramp = RAMP_IN;
    if (this.fading) this.fading = false;
    else this.tell({ type: "ended", key: clip.key });
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const length = outputs[0]![0]!.length;
    const clip = this.clips[0];
    let written = 0;
    if (clip && (clip.started || clip.ended || clip.source.available >= HEAD_START)) {
      const output = outputs[clip.voice]![0]!;
      written = clip.source.pull(output, 0, length);
      if (written < length && clip.ended && !clip.flushed) {
        clip.source.flush();
        clip.flushed = true;
        written += clip.source.pull(output, written, length - written);
      }
      if (written) {
        if (!clip.started) {
          clip.started = true;
          this.tell({ type: "started", key: clip.key });
        }
        this.shape(output, written);
        this.last[clip.voice] = output[written - 1]!;
      }
      // A clip that ran dry has either finished or is waiting for the engine;
      // a stopped one has nothing more to wait for.
      if (this.fading ? written < length || this.fadeLeft === 0 : written < length && clip.ended) this.finish(clip);
      else if (written < length) this.ramp = RAMP_IN;
    }
    this.settle(outputs, written ? clip?.voice : undefined, written);
    return true;
  }

  private shape(output: Float32Array, count: number) {
    if (this.fading) {
      for (let index = 0; index < count; index += 1) {
        output[index]! *= this.fadeLeft / FADE_OUT;
        if (this.fadeLeft > 0) this.fadeLeft -= 1;
      }
    }
    for (let index = 0; index < count && this.ramp > 0; index += 1) {
      this.ramp -= 1;
      output[index]! *= 1 - this.ramp / RAMP_IN;
    }
  }

  /** Lets a voice that fell silent run out instead of cutting it. */
  private settle(outputs: Float32Array[][], speaking: number | undefined, written: number) {
    for (let voice = 0; voice < outputs.length; voice += 1) {
      let value = this.last[voice] ?? 0;
      if (Math.abs(value) < 1e-5) continue;
      const output = outputs[voice]![0]!;
      const from = voice === speaking ? written : 0;
      if (from >= output.length) continue;
      for (let index = from; index < output.length; index += 1) {
        value *= DECAY;
        output[index] = value;
      }
      this.last[voice] = value;
    }
  }
}

registerProcessor("wispos-voice-player", VoicePlayer);
