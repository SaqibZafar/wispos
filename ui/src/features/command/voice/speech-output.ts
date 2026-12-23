import type { EngineEvent, EngineRequest, PersonaId } from "../contract";
import type { Speaker, SpeakerEvents } from "./audio/speaker";
import { engineSpeed } from "./audio/persona-chain";

export interface SpeechOutputEvents {
  /** Something became audible, or everything went quiet. */
  onChange: () => void;
  /** Everything queued has been heard; not called after `cancel()`. */
  onFinished: () => void;
  /** What was queued will not be heard. */
  onCancelled: () => void;
  onFirstAudio: (milliseconds: number) => void;
}

interface Sentence {
  id: string;
  text: string;
  persona: PersonaId;
  started: boolean;
}

/** An engine, or an audio device, that is silent for this long has failed. */
const ENGINE_STALL_MS = 15_000;
const PLAYBACK_STALL_MS = 45_000;
/** The room and the echo canceller need a moment after the last sample. */
const ECHO_TAIL_MS = 700;

type Player = Pick<Speaker, "prepare" | "play" | "finish" | "stop" | "rest" | "setDucked" | "setVolume">;

/**
 * Speaks sentences in order. Each one is a request of its own, so a reply that
 * is still being written never blocks an answer that is ready.
 */
export class SpeechOutput {
  private readonly speaker: Player;
  private queue: Sentence[] = [];
  private count = 0;
  private stall: ReturnType<typeof setTimeout> | undefined;
  private waitingSince: number | null = null;
  /** What was audible and until when, newest last. */
  private heard: Array<{ text: string; until: number }> = [];

  constructor(
    private readonly send: (request: EngineRequest) => boolean,
    private readonly events: SpeechOutputEvents,
    createSpeaker: (events: SpeakerEvents) => Player,
  ) {
    this.speaker = createSpeaker({
      onStarted: (id) => this.started(id),
      onEnded: (id) => this.ended(id),
      onError: () => this.abandon(),
    });
  }

  /** Something is queued or playing. */
  get busy(): boolean {
    return this.queue.length > 0;
  }

  /** The operator hears it now. */
  get audible(): boolean {
    return this.queue[0]?.started === true;
  }

  /** What a microphone may have picked up since `moment`. */
  heardSince(moment: number): string {
    return this.heard.filter(({ until }) => until + ECHO_TAIL_MS >= moment).map(({ text }) => text).join(" ");
  }

  prepare(): void {
    this.speaker.prepare();
  }

  setVolume(volume: number): void {
    this.speaker.setVolume(volume);
  }

  setDucked(ducked: boolean): void {
    this.speaker.setDucked(ducked);
  }

  /** Returns false when there is no engine to speak with. */
  say(sentences: readonly string[], persona: PersonaId, speechRate: number): boolean {
    if (!this.busy) this.waitingSince = performance.now();
    for (const text of sentences) {
      const id = `s${++this.count}`;
      if (!this.send({ type: "speak", id, text, persona, speed: engineSpeed(persona, speechRate), last: true })) {
        this.cancel();
        return false;
      }
      this.queue.push({ id, text, persona, started: false });
    }
    this.watch();
    return true;
  }

  cancel(): void {
    if (!this.busy) return;
    this.silenceCurrent();
    this.queue = [];
    this.watch();
    this.send({ type: "cancel-speech" });
    this.speaker.stop();
    this.events.onCancelled();
    this.events.onChange();
  }

  /** Gives up on speech the engine or the audio device will not deliver. */
  abandon(): void {
    if (!this.busy) return;
    this.cancel();
    this.events.onFinished();
  }

  receive(event: Extract<EngineEvent, { type: "audio" | "speak-done" }>): void {
    const sentence = this.queue.find(({ id }) => id === event.id);
    // Late audio of a cancelled sentence.
    if (!sentence) return;
    if (event.type === "audio") this.speaker.play(sentence.id, sentence.persona, event.pcm, event.sampleRate);
    else this.speaker.finish(sentence.id);
    this.watch();
  }

  private started(id: string) {
    const sentence = this.queue.find((item) => item.id === id);
    if (!sentence) return;
    sentence.started = true;
    this.heard = [...this.heard.slice(-5), { text: sentence.text, until: Infinity }];
    if (this.waitingSince !== null) this.events.onFirstAudio(Math.round(performance.now() - this.waitingSince));
    this.waitingSince = null;
    this.watch();
    this.events.onChange();
  }

  private ended(id: string) {
    const index = this.queue.findIndex((sentence) => sentence.id === id);
    if (index < 0) return;
    this.silenceCurrent();
    this.queue.splice(0, index + 1);
    this.watch();
    if (this.busy) return;
    this.speaker.rest();
    this.events.onChange();
    this.events.onFinished();
  }

  private silenceCurrent() {
    const now = performance.now();
    for (const item of this.heard) if (item.until === Infinity) item.until = now;
  }

  private watch() {
    clearTimeout(this.stall);
    if (this.busy) this.stall = setTimeout(() => this.abandon(), this.audible ? PLAYBACK_STALL_MS : ENGINE_STALL_MS);
  }
}
