import { PERSONA_IDS, type PersonaId } from "../../contract";
import type { SharedAudioContext } from "./audio-context";
import { personaChain, VOICE_PITCH } from "./persona-chain";
import type { PlayerEvent, PlayerRequest } from "./player-protocol";

export interface SpeakerEvents {
  onStarted: (key: string) => void;
  onEnded: (key: string) => void;
  onError: (error: unknown) => void;
}

interface Output {
  context: AudioContext;
  player: AudioWorkletNode;
  /** Closed when speech is stopped, so no reverb outlives it. */
  gate: GainNode;
  /** Turned down while the operator talks over a reply. */
  duck: GainNode;
  analyser: AnalyserNode;
  volume: GainNode;
}

const DUCKED = 0.18;

function glide(param: AudioParam, value: number, seconds: number, context: AudioContext) {
  param.cancelScheduledValues(context.currentTime);
  param.setValueAtTime(param.value, context.currentTime);
  param.linearRampToValueAtTime(value, context.currentTime + seconds);
}

/** Even steps of the setting should sound even. */
const volumeGain = (volume: number) => volume * volume;

/** Plays the engine's audio in the persona's voice. */
export class Speaker {
  private output: Promise<Output> | null = null;
  private ready: Output | null = null;
  private volume = 1;
  private holding = false;
  private gateOpen = true;

  constructor(private readonly audio: SharedAudioContext, private readonly events: SpeakerEvents) {}

  /** Wakes the audio device ahead of a reply, so its first word is not delayed. */
  prepare(): void {
    this.withOutput(() => undefined);
    if (!this.holding) {
      void this.audio.acquire().catch(() => undefined).finally(() => this.audio.release());
    }
  }

  play(key: string, persona: PersonaId, pcm: Float32Array, sampleRate: number): void {
    this.hold(true);
    this.withOutput((output) => {
      if (!this.gateOpen) {
        this.gateOpen = true;
        glide(output.gate.gain, 1, 0.01, output.context);
      }
      this.post(output, { type: "audio", key, voice: PERSONA_IDS.indexOf(persona), pcm, sampleRate, pitch: VOICE_PITCH[persona] }, [pcm.buffer]);
    });
  }

  /** The clip is complete; `onEnded` follows once it has been heard. */
  finish(key: string): void {
    this.withOutput((output) => this.post(output, { type: "end", key }));
  }

  /** Fades out within 40 ms and forgets everything queued. */
  stop(): void {
    this.withOutput((output) => {
      this.post(output, { type: "stop" });
      this.gateOpen = false;
      glide(output.gate.gain, 0, 0.05, output.context);
      output.duck.gain.cancelScheduledValues(output.context.currentTime);
      output.duck.gain.setValueAtTime(1, output.context.currentTime + 0.06);
    });
    this.hold(false);
  }

  /** Call when nothing is left to play, so the audio device can rest. */
  rest(): void {
    this.hold(false);
  }

  setDucked(ducked: boolean): void {
    if (this.ready) glide(this.ready.duck.gain, ducked ? DUCKED : 1, ducked ? 0.03 : 0.15, this.ready.context);
  }

  setVolume(volume: number): void {
    this.volume = volume;
    if (this.ready) glide(this.ready.volume.gain, volumeGain(volume), 0.03, this.ready.context);
  }

  /** Behind the persona's sound and before the volume, so the display does not depend on the setting. */
  get analyser(): AnalyserNode | null {
    return this.holding ? this.ready?.analyser ?? null : null;
  }

  private hold(needed: boolean) {
    if (needed === this.holding) return;
    this.holding = needed;
    if (needed) void this.audio.acquire().catch(() => undefined);
    else this.audio.release();
  }

  private withOutput(use: (output: Output) => void) {
    // Promise callbacks keep their order, so chunks can never overtake each other.
    this.output ??= this.build();
    this.output.then(use).catch((error: unknown) => {
      this.output = null;
      this.events.onError(error);
    });
  }

  private post(output: Output, request: PlayerRequest, transfer: Transferable[] = []) {
    output.player.port.postMessage(request, transfer);
  }

  private async build(): Promise<Output> {
    const context = await this.audio.acquire().finally(() => this.audio.release());
    const player = new AudioWorkletNode(context, "wispos-voice-player", {
      numberOfInputs: 0, numberOfOutputs: PERSONA_IDS.length, outputChannelCount: PERSONA_IDS.map(() => 1),
    });
    const gate = new GainNode(context);
    const duck = new GainNode(context);
    const analyser = new AnalyserNode(context, { fftSize: 1_024, smoothingTimeConstant: 0 });
    const volume = new GainNode(context, { gain: volumeGain(this.volume) });
    PERSONA_IDS.forEach((persona, index) => {
      const input = new GainNode(context);
      player.connect(input, index);
      personaChain(context, persona, input).connect(gate);
    });
    gate.connect(duck).connect(analyser).connect(volume).connect(context.destination);
    player.port.onmessage = ({ data }: MessageEvent<PlayerEvent>) => {
      if (data.type === "started") this.events.onStarted(data.key);
      else this.events.onEnded(data.key);
    };
    this.ready = { context, player, gate, duck, analyser, volume };
    return this.ready;
  }
}
