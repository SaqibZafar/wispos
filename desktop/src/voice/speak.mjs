// The speaking half of the engine, a process of its own: synthesis keeps its
// thread busy for a tenth of a second at a time, which hearing must not notice.
import { readFileSync } from "node:fs";
import path from "node:path";
import { Kokoro, LONGEST, SAMPLE_RATE } from "./kokoro.mjs";
import { Phonemizer } from "./phonemes.mjs";
import { Speller } from "./speller.mjs";
import { finished, readable, sentences } from "./text.mjs";

/** `gain` makes both voices equally loud. bm_lewis hurries by nature; at this `pace` Ultron is a little slower than Jarvis. */
const PERSONAS = {
  jarvis: { voice: "bm_george", pace: 1, gain: 1.3 },
  ultron: { voice: "bm_lewis", pace: 0.85, gain: 1.5 },
};
const SPEEDS = [0.5, 2];
/** Silence after a sentence, by its closing mark. */
const PAUSE_MS = { ".": 260, "!": 280, "?": 300, ",": 120, ";": 180, ":": 180 };
/** How much sound may wait to be played. More would be wasted when a reply is interrupted. */
const AHEAD_MS = 8_000;
const FADE = Math.round(SAMPLE_RATE * 0.004);

const [directory, device] = process.argv.slice(2);

/** What a reply still has to say, in order: { epoch, id, sentence, persona, speed } or { epoch, id, done }. */
let queue = [];
/** Unfinished sentences and the number of pieces sent, by reply. */
let replies = new Map();
/** Raised by every interruption, so work for an older one stops. */
let epoch = 0;
let playedUntil = 0;
let page = null;

/** Sentences that are too long for the model are cut at a clause, near the middle. */
function chunks(phonemes) {
  if (phonemes.length <= LONGEST) return [phonemes];
  const middle = phonemes.length / 2;
  const cuts = [...phonemes.matchAll(/[,;:] /g)].map(({ index }) => index + 1);
  const nearest = (places) => places.reduce((best, at) => (Math.abs(at - middle) < Math.abs(best - middle) ? at : best), places[0]);
  let cut = nearest(cuts);
  if (cut === undefined || Math.abs(cut - middle) > middle * 0.7) cut = nearest([...phonemes.matchAll(/ /g)].map(({ index }) => index)) ?? Math.floor(middle);
  const head = phonemes.slice(0, cut).trim();
  return [...chunks(/[,;:]$/.test(head) ? head : `${head},`), ...chunks(phonemes.slice(cut).trim())];
}

function shape(piece, gain, isFirst) {
  for (let i = 0; i < piece.length; i += 1) {
    const sample = piece[i] * gain;
    // Only peaks are rounded off; everything below stays as it was.
    piece[i] = Math.abs(sample) < 0.8 ? sample : Math.sign(sample) * (0.8 + 0.2 * Math.tanh((Math.abs(sample) - 0.8) / 0.2));
  }
  if (isFirst) for (let i = 0; i < Math.min(FADE, piece.length); i += 1) piece[i] *= i / FADE;
}

function send(job, pcm, synthMs) {
  const reply = replies.get(job.id);
  page.postMessage({ type: "audio", id: job.id, seq: reply.pieces, sampleRate: SAMPLE_RATE, pcm, synthMs, epoch: job.epoch });
  reply.pieces += 1;
  playedUntil = Math.max(playedUntil, performance.now()) + (pcm.length / SAMPLE_RATE) * 1000;
}

let speaking = false;
async function work(engine) {
  if (speaking) return;
  speaking = true;
  while (queue.length) {
    const job = queue.shift();
    const isStale = () => job.epoch !== epoch;
    try {
      if (job.done) {
        page.postMessage({ type: "speak-done", id: job.id, epoch: job.epoch });
        replies.delete(job.id);
        continue;
      }
      const { voice, pace, gain } = PERSONAS[job.persona];
      for (const phonemes of chunks(engine.phonemizer.convert(job.sentence))) {
        while (!isStale() && playedUntil - performance.now() > AHEAD_MS) await new Promise((resolve) => setTimeout(resolve, 100));
        let since = performance.now();
        let isFirst = true;
        for await (const piece of engine.kokoro.speak(phonemes, voice, job.speed * pace)) {
          if (isStale()) break;
          shape(piece, gain, isFirst);
          send(job, piece, Math.round(performance.now() - since));
          since = performance.now();
          isFirst = false;
        }
        if (isStale()) break;
        send(job, new Float32Array(Math.round((SAMPLE_RATE * (PAUSE_MS[phonemes.at(-1)] ?? 100)) / 1000 / job.speed)), 0);
      }
    } catch (error) {
      // A graphics driver that was reset does not come back in this process.
      process.parentPort.postMessage({ type: "failed", message: String(error?.message ?? error) });
      return;
    }
  }
  speaking = false;
}

function receive(engine, request) {
  if (request.type === "cancel-speech") {
    epoch = request.epoch;
    queue = [];
    replies = new Map();
    playedUntil = 0;
    return;
  }
  const { id, persona, last } = request;
  const speed = Math.min(SPEEDS[1], Math.max(SPEEDS[0], Number(request.speed) || 1));
  const reply = replies.get(id) ?? { waiting: "", pieces: 0 };
  replies.set(id, reply);
  const text = /[.!?,;:…]$/.test(reply.waiting) && /^[\p{L}\p{N}]/u.test(request.text) ? `${reply.waiting} ${request.text}` : reply.waiting + request.text;
  const [ready, rest] = last ? [text, ""] : finished(text);
  reply.waiting = rest;
  for (const sentence of sentences(readable(ready))) {
    queue.push({ epoch, id, sentence: /[.!?,;:]$/.test(sentence) ? sentence : `${sentence}.`, persona: persona in PERSONAS ? persona : "jarvis", speed });
  }
  if (last) queue.push({ epoch, id, done: true });
  void work(engine);
}

async function load() {
  const file = (name) => path.join(directory, name);
  const phonemizer = new Phonemizer(readFileSync(file("lexicon-gb-en.txt"), "utf8"), new Speller(readFileSync(file("speller.safetensors"))));
  const kokoro = await Kokoro.load(directory, device, Object.values(PERSONAS).map(({ voice }) => voice));
  // The first run compiles the graph, and shows whether this graphics card can be trusted with it.
  let loudest = 0;
  for await (const piece of kokoro.speak(phonemizer.convert("Good evening, sir."), PERSONAS.jarvis.voice, 1)) {
    for (const sample of piece) loudest = Math.max(loudest, Math.abs(sample));
  }
  if (loudest < 0.05) throw new Error("The voice model stayed silent.");
  return { phonemizer, kokoro };
}

const loading = load();
process.parentPort.on("message", async ({ data, ports }) => {
  const engine = await loading.catch(() => null);
  if (data.type !== "connect" || !engine) return;
  page = ports[0];
  page.on("message", (event) => receive(engine, event.data));
  page.start();
});
loading.then(
  () => process.parentPort.postMessage({ type: "ready", device: device === "gpu" ? "GPU (DirectML)" : "CPU" }),
  (error) => process.parentPort.postMessage({ type: "failed", message: String(error?.message ?? error) }),
);
