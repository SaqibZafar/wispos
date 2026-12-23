// The hearing half of the engine: voice detection, end of turn and speech
// recognition. It also holds the page's port, and passes everything about
// speaking on to speak.mjs.
import { initialize, TranscribeModel } from "transcribe-cpp";
import { FRAME, join, Utterances } from "./utterances.mjs";

const [speechFile, voiceFile, turnFile, device] = process.argv.slice(2);

const SAMPLE_RATE = 16_000;
/** `attContextRight` 3 recognises in steps of 320 ms; less is quicker and makes more mistakes. */
const STREAM = { language: "en-GB", family: { kind: "parakeet", attContextRight: 3 } };
/** Milliseconds of sound that make the last step of a transcription as long as 1, 2, 3, 4 and 5 of the model's frames. */
const REHEARSALS = [290, 370, 450, 530, 890];

const tell = (message) => process.parentPort.postMessage(message);
/** The manager starts a fresh process: a graphics driver that was reset does not come back in this one. */
const fail = (error) => tell({ type: "failed", message: String(error?.message ?? error) });

class Recogniser {
  #session;
  #work = Promise.resolve();

  constructor(session) {
    this.#session = session;
  }

  /** One transcription at a time: a new one begins when the one before it is done. */
  start(onPartial) {
    let stream = null;
    let shown = "";
    let waiting = [];
    let isAbandoned = false;
    const then = (step) => {
      this.#work = this.#work.then(step);
      this.#work.catch(fail);
      return this.#work;
    };
    /** Everything that has piled up goes in at once, so a busy graphics card catches up. */
    const feed = async () => {
      if (!waiting.length || isAbandoned) return;
      const audio = join(waiting);
      waiting = [];
      await stream.feed(audio);
      const text = stream.text.full.trim();
      if (isAbandoned || !text || text === shown) return;
      shown = text;
      onPartial(text);
    };
    const end = () => {
      stream.reset();
      return shown;
    };
    then(async () => { stream = await this.#session.stream(STREAM); });
    return {
      feed(frame) {
        waiting.push(frame);
        void then(feed);
      },
      finish: () => then(async () => {
        await feed();
        await stream.finalize();
        shown = stream.text.full.trim();
        return end();
      }),
      abandon() {
        isAbandoned = true;
        void then(end);
      },
    };
  }
}

async function load() {
  await initialize();
  const [speech, voice, turn] = await Promise.all([
    TranscribeModel.load(speechFile, { backend: device === "gpu" ? "auto" : "cpu" }),
    TranscribeModel.load(voiceFile, { backend: "cpu" }),
    TranscribeModel.load(turnFile, { backend: "cpu" }),
  ]);
  const recogniser = new Recogniser(speech.createSession());
  const detector = voice.createVadSession({ nThreads: 1 });
  const turns = turn.createTurnSession({ nThreads: 4 });

  // The graphics driver compiles shaders for every size of step on first use. The first
  // sentence somebody says should not wait for that: it takes up to a second per size.
  const hum = Float32Array.from({ length: SAMPLE_RATE }, (_, i) => Math.sin(i / 12) * 0.1);
  for (const milliseconds of REHEARSALS) {
    const rehearsal = recogniser.start(() => {});
    rehearsal.feed(hum.slice(0, (milliseconds * SAMPLE_RATE) / 1_000));
    await rehearsal.finish();
  }
  await turns.run(hum);

  const isGpu = speech.device.deviceType === "gpu" || speech.device.deviceType === "igpu";
  return { recogniser, detector, turns, label: `${speech.device.description} (${isGpu ? speech.backend.replace(/\d+$/, "") : "CPU"})` };
}

let page = null;
let speech = null;
/** Counts interruptions of speech. Sound from before the last one is not passed on. */
let epoch = 0;

/** A fresh page knows nothing of the one before it, so nothing carries over. */
function connect(port, number, { recogniser, detector, turns }) {
  page?.close();
  page = port;
  const emit = (event) => port.postMessage(event);
  silence();
  const utterances = new Utterances({
    detect: async (frame) => (await detector.streamFeed(frame)).probs.at(-1) ?? 0,
    forget: () => detector.streamReset(),
    isOver: async (audio) => (await turns.run(audio)).p,
    recognise: () => recogniser.start((text) => emit({ type: "partial", text })),
    emit,
  });
  let rest = new Float32Array(0);
  const requests = {
    listen: ({ mode }) => {
      rest = new Float32Array(0);
      return utterances.listen(mode);
    },
    audio: ({ pcm }) => {
      const samples = rest.length ? join([rest, pcm]) : pcm;
      let at = 0;
      let last;
      for (; at + FRAME <= samples.length; at += FRAME) last = utterances.hear(samples.length === FRAME ? samples : samples.slice(at, at + FRAME));
      rest = samples.slice(at);
      return last;
    },
    "end-turn": () => utterances.endTurn(),
    "cancel-turn": () => utterances.cancelTurn(),
    speak: (request) => speech?.postMessage({ ...request, epoch }),
    "cancel-speech": silence,
  };
  port.on("message", ({ data }) => {
    if (page === port && data && Object.hasOwn(requests, data.type)) requests[data.type](data)?.catch(fail);
  });
  port.on("close", () => {
    if (page !== port) return;
    page = null;
    silence();
    void utterances.listen("off").catch(fail);
    tell({ type: "page-closed", page: number });
  });
  port.start();
}

function silence() {
  epoch += 1;
  speech?.postMessage({ type: "cancel-speech", epoch });
}

function connectSpeech(port) {
  speech = port;
  port.on("message", ({ data: { epoch: from, ...event } }) => {
    if (from === epoch) page?.postMessage(event);
  });
  port.start();
}

const loading = load();
process.parentPort.on("message", async ({ data, ports }) => {
  if (data.type === "speech") connectSpeech(ports[0]);
  if (data.type !== "page") return;
  const models = await loading.catch(() => null);
  if (models) connect(ports[0], data.page, models);
});
loading.then(({ label }) => tell({ type: "ready", device: label }), fail);
