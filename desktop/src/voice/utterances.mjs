// Decides when somebody starts and stops speaking, and hands that stretch of
// sound, and nothing else, to the recogniser. The models come in from outside.

/** Samples in a frame: the voice detector works in steps of 32 ms. */
export const FRAME = 512;
const FRAME_MS = 32;
const inFrames = (milliseconds) => Math.round(milliseconds / FRAME_MS);

/** Speech has begun when this many of the last few frames contain a voice. */
const ONSET = { voiced: 3, of: 4 };
const VOICE = 0.5;
const NO_VOICE = 0.35;
/** Whoever holds the button means to speak, so a hint of a voice is enough. */
const HINT_OF_VOICE = 0.25;
/** The start of a word is quieter than its middle: keep what came just before. */
const LEAD_IN = inFrames(300);
/** From this silence on, the turn model is asked again and again whether the speaker has finished. */
const FIRST_CHECK = inFrames(256);
const CHECK_EVERY = inFrames(96);
/** The shorter the silence, the surer it has to be: people pause while they think. */
const certaintyAfter = (silence) => Math.max(0.5, 0.92 - ((silence - FIRST_CHECK) * FRAME_MS) / 1_000);
/** Silence that ends an utterance whatever the model thinks. */
const LONGEST_PAUSE = inFrames(1_600);
/** After a cancelled utterance, somebody who has been silent for this long is saying something new. */
const NEW_START = inFrames(400);
/** The turn model listens to the last 8 seconds. */
const TURN_CONTEXT = inFrames(8_000);
const LONGEST_UTTERANCE = inFrames(60_000);

export function join(frames) {
  const joined = new Float32Array(frames.reduce((sum, frame) => sum + frame.length, 0));
  let at = 0;
  for (const frame of frames) {
    joined.set(frame, at);
    at += frame.length;
  }
  return joined;
}

/**
 * `parts`:
 * - `detect(frame)`: how likely the frame contains a voice, 0..1
 * - `forget()`: the next frame does not follow the last one
 * - `isOver(audio)`: how likely the speaker has finished, 0..1
 * - `recognise()`: starts a transcription, `{ feed(frame), finish(): text, abandon() }`
 * - `emit(event)`: tells the page
 *
 * Calls are handled in the order they are made.
 */
export class Utterances {
  #parts;
  #mode = "off";
  #steps = Promise.resolve();
  /** The utterance being spoken: { transcription, frames, lastVoice, silence }, silence counted in frames. */
  #open = null;
  #isChecking = false;
  /** Resolves when the text of the last utterance has been sent. */
  #closing = Promise.resolve();
  /** Raised to drop texts that are still being worked out. */
  #epoch = 0;
  #recent = [];
  #voiced = [];
  /** Frames of silence still to come before the words after a cancelled utterance count again. */
  #ignores = 0;

  constructor(parts) {
    this.#parts = parts;
  }

  /** Resolves when everything asked for so far has been handled, or rejects when a model failed. */
  get settled() {
    return this.#steps.then(() => this.#closing);
  }

  listen(mode) {
    return this.#step(async () => {
      if (mode === this.#mode) return;
      this.#drop();
      this.#mode = mode;
      this.#ignores = 0;
      await this.#parts.forget();
    });
  }

  hear(frame) {
    const at = performance.now();
    return this.#step(async () => {
      if (this.#mode === "off") return;
      const voice = await this.#parts.detect(frame);
      if (this.#open) this.#continue(this.#open, frame, voice, at);
      else await this.#wait(frame, voice, at);
    });
  }

  endTurn() {
    const at = performance.now();
    return this.#step(async () => {
      if (this.#open) return this.#close(this.#open, at);
      await this.#closing;
      this.#parts.emit({ type: "no-speech" });
    });
  }

  cancelTurn() {
    return this.#step(async () => {
      if (this.#open && this.#mode === "hands-free") this.#ignores = NEW_START;
      this.#drop();
    });
  }

  #step(step) {
    this.#steps = this.#steps.then(step);
    return this.#steps;
  }

  /** Nobody is speaking yet. */
  async #wait(frame, voice, at) {
    if (this.#ignores) {
      this.#ignores = voice < VOICE ? this.#ignores - 1 : NEW_START;
      return;
    }
    this.#voiced = [...this.#voiced, voice >= VOICE].slice(-ONSET.of);
    this.#recent = [...this.#recent, frame].slice(-(LEAD_IN + ONSET.voiced));
    const voicedFrames = this.#voiced.filter(Boolean).length;
    if (this.#mode === "push-to-talk" ? voice < HINT_OF_VOICE : voicedFrames < ONSET.voiced) return;

    // The page should never hear of a new utterance before the text of the last one.
    await this.#closing;
    const transcription = this.#parts.recognise();
    for (const early of this.#recent) transcription.feed(early);
    this.#open = { transcription, frames: this.#recent, lastVoice: at, silence: 0 };
    this.#clear();
    this.#parts.emit({ type: "speech-start" });
  }

  #continue(utterance, frame, voice, at) {
    utterance.frames.push(frame);
    utterance.transcription.feed(frame);
    if (voice >= VOICE) {
      utterance.lastVoice = at;
      utterance.silence = 0;
    } else if (voice < NO_VOICE) {
      utterance.silence += 1;
    }
    if (utterance.frames.length >= LONGEST_UTTERANCE) return this.#close(utterance, at);
    // With push to talk, the button decides.
    if (this.#mode !== "hands-free") return;
    if (utterance.silence >= LONGEST_PAUSE) return this.#close(utterance, utterance.lastVoice);
    const waited = utterance.silence - FIRST_CHECK;
    if (voice < NO_VOICE && waited >= 0 && waited % CHECK_EVERY === 0) void this.#check(utterance, certaintyAfter(utterance.silence));
  }

  /** Runs beside the steps, so no sound waits for the turn model. */
  async #check(utterance, certainty) {
    if (this.#isChecking) return; // On a slow computer they would pile up.
    this.#isChecking = true;
    const { lastVoice } = utterance;
    const likelihood = await this.#parts.isOver(join(utterance.frames.slice(-TURN_CONTEXT)));
    this.#isChecking = false;
    if (likelihood >= certainty && this.#open === utterance && utterance.lastVoice === lastVoice) this.#close(utterance, lastVoice);
  }

  #close({ transcription }, since) {
    const epoch = this.#epoch;
    this.#open = null;
    this.#clear();
    this.#closing = transcription.finish().then((text) => {
      const isWanted = text && epoch === this.#epoch;
      this.#parts.emit(isWanted ? { type: "final", text, sttMs: Math.round(performance.now() - since) } : { type: "no-speech" });
    });
    // Whoever awaits `settled` gets the error; it must not count as unhandled until then.
    this.#closing.catch(() => {});
  }

  #drop() {
    this.#epoch += 1;
    this.#clear();
    if (!this.#open) return;
    this.#open.transcription.abandon();
    this.#open = null;
    this.#parts.emit({ type: "no-speech" });
  }

  #clear() {
    this.#recent = [];
    this.#voiced = [];
  }
}
