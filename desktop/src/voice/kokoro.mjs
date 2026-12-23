// Runs the Kokoro-82M voice model: phonemes in, sound out in pieces of up to
// three seconds, the first one after about 0.2 s however long the sentence is.
import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import ort from "onnxruntime-node";
import { kokoroParts, TENSORS } from "./onnx-split.mjs";

export const SAMPLE_RATE = 24_000;
/** The most phonemes one sentence may have. */
export const LONGEST = 500;

/** One step of the model's clock: 25 ms. */
const FRAME = 600;
/** Every vocoder run has this many frames. DirectML compiles the graph for one size and is slow with any other. */
const WINDOW = 130;
/** Frames at the edges of a window that are only there as context. */
const CONTEXT = 10;
/** Samples over which one window fades into the next. */
const BLEND = 240;
/** The voice starts just before the model's opening silence ends, and is over long before its closing one begins. */
const LEAD = 3;
const CLOSING = 5;
const SILENCE = 0.003;

const STYLE_SIZE = 256;
const STYLES_PER_VOICE = 510;
/** Places in voices.bin, from the model's own list of speakers. */
const VOICES = { bm_daniel: 24, bm_fable: 25, bm_george: 26, bm_lewis: 27 };

const floats = (data, ...shape) => new ort.Tensor("float32", data, shape);

/** Which frames each vocoder run covers. Neighbours overlap by their context. */
function* windows(from, to, frames) {
  for (let at = from; at < to;) {
    let start = at === from ? at : at - CONTEXT;
    let until = start + WINDOW - CONTEXT;
    if (start + WINDOW >= to) {
      until = to;
      start = Math.max(0, Math.min(start, frames - WINDOW));
    }
    yield { start, at, until };
    at = until;
  }
}

export class Kokoro {
  #sessions;
  #ids;
  #styles = new Map();

  constructor(sessions, ids) {
    this.#sessions = sessions;
    this.#ids = ids;
  }

  /** `device` is "gpu" or "cpu". Only the vocoder is worth the trip to the GPU. */
  static async load(directory, device, voices) {
    const file = (name) => path.join(directory, name);
    const parts = kokoroParts(file("model.onnx"));
    const cpu = (threads) => ({ executionProviders: ["cpu"], intraOpNumThreads: threads, logSeverityLevel: 3 });
    // The last two settings are what DirectML demands.
    const gpu = { executionProviders: ["dml", "cpu"], logSeverityLevel: 3, enableMemPattern: false, executionMode: "sequential" };
    const cores = Math.max(2, Math.floor(availableParallelism() / 2));
    const [encoder, prosody, vocoder] = await Promise.all([
      ort.InferenceSession.create(parts.encoder, cpu(Math.min(4, cores))),
      ort.InferenceSession.create(parts.prosody, cpu(Math.min(4, cores))),
      ort.InferenceSession.create(parts.vocoder, device === "gpu" ? gpu : cpu(Math.min(8, cores))),
    ]);
    const ids = new Map(readFileSync(file("tokens.txt"), "utf8").split("\n").filter(Boolean).map((line) => {
      const at = line.lastIndexOf(" ");
      return [line.slice(0, at), BigInt(line.slice(at + 1))];
    }));
    const kokoro = new Kokoro({ encoder, prosody, vocoder }, ids);
    const handle = openSync(file("voices.bin"), "r");
    try {
      for (const voice of voices) {
        const styles = new Float32Array(STYLES_PER_VOICE * STYLE_SIZE);
        readSync(handle, new Uint8Array(styles.buffer), 0, styles.byteLength, VOICES[voice] * styles.byteLength);
        kokoro.#styles.set(voice, styles);
      }
    } finally {
      closeSync(handle);
    }
    return kokoro;
  }

  /** The sound of one sentence, without the silence around it. It has to end with a punctuation mark. */
  async *speak(phonemes, voice, speed) {
    const ids = Array.from(phonemes, (phoneme) => this.#ids.get(phoneme)).filter((id) => id !== undefined).slice(0, LONGEST);
    if (!ids.length) return;
    const tokens = ids.length + 2;
    // The voice has one style for every length of sentence.
    const style = floats(this.#styles.get(voice).slice((ids.length - 1) * STYLE_SIZE, ids.length * STYLE_SIZE), 1, STYLE_SIZE);
    const encoded = await this.#sessions.encoder.run({
      tokens: new ort.Tensor("int64", BigInt64Array.from([0n, ...ids, 0n]), [1, tokens]), style, speed: floats(Float32Array.of(speed), 1),
    });

    const durations = Array.from(encoded[TENSORS.durations].data, Number);
    const tokenAt = durations.flatMap((count, token) => Array(count).fill(token));
    const frames = tokenAt.length;
    /** Repeats each token's column for as many frames as the token lasts. */
    const byFrame = (tensor, rows, count, frameAt) => {
      const spread = new Float32Array(rows * count);
      for (let frame = 0; frame < count; frame += 1) {
        const token = tokenAt[frameAt(frame)];
        for (let row = 0; row < rows; row += 1) spread[row * count + frame] = tensor.data[row * tokens + token];
      }
      return floats(spread, 1, rows, count);
    };
    const melody = await this.#sessions.prosody.run({ [TENSORS.prosodyByFrame]: byFrame(encoded[TENSORS.prosodyByToken], 640, frames, (frame) => frame), style });
    const pitch = melody[TENSORS.pitch].data;
    const energy = melody[TENSORS.energy].data;

    // How far the voice's wave has turned at every half frame. A window that
    // starts at the same angle continues the wave of the one before it.
    const turns = new Float64Array(pitch.length + 1);
    pitch.forEach((hertz, index) => { turns[index + 1] = turns[index] + (hertz * FRAME) / 2 / SAMPLE_RATE; });

    let tail = null; // What the last window would have said next.
    let quiet = new Float32Array(0); // Silence that only counts when more speech follows.
    for (const { start, at, until } of windows(Math.max(0, durations[0] - LEAD), frames - CLOSING, frames)) {
      // The run below blocks this process, so let a request to stop in first.
      await new Promise((resolve) => setImmediate(resolve));
      // A sentence shorter than the window is repeated, which keeps its loudness and tone as they were.
      const frameAt = (index) => (start + index) % frames;
      const halfFrames = (values) => Float32Array.from({ length: WINDOW * 2 }, (_, index) => values[2 * frameAt(index >> 1) + (index & 1)]);
      const pitches = halfFrames(pitch);
      const turned = turns[2 * start] % 1;
      pitches[0] += ((turned > 0.5 ? turned - 1 : turned) * SAMPLE_RATE * 2) / FRAME;
      const { audio } = await this.#sessions.vocoder.run({
        [TENSORS.soundByFrame]: byFrame(encoded[TENSORS.soundByToken], 512, WINDOW, frameAt),
        [TENSORS.pitch]: floats(pitches, 1, WINDOW * 2), [TENSORS.energy]: floats(halfFrames(energy), 1, WINDOW * 2), style,
      });

      const from = (at - start) * FRAME;
      const to = (until - start) * FRAME;
      const piece = new Float32Array(quiet.length + to - from);
      piece.set(quiet);
      piece.set(audio.data.subarray(from, to), quiet.length);
      if (tail) for (let i = 0; i < BLEND; i += 1) piece[quiet.length + i] = tail[i] + ((piece[quiet.length + i] - tail[i]) * i) / BLEND;
      tail = audio.data.slice(to, to + BLEND);
      if (!Number.isFinite(piece.reduce((sum, sample) => sum + sample, 0))) throw new Error("The voice model returned broken audio.");

      let end = piece.length;
      while (end > 0 && Math.abs(piece[end - 1]) < SILENCE) end -= 1;
      quiet = piece.slice(end);
      if (end) yield piece.slice(0, end);
    }
  }
}
