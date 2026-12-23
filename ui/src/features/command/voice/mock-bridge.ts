import { PERSONAS, type EngineEvent, type EngineRequest, type EngineStatus, type PersonaId, type WisposDesktopBridge } from "../contract";
import { getCommandPreferences } from "../preferences";

/**
 * A pretend speech engine, so every state of the interface can be seen in a
 * normal browser during development. localStorage "wispos.mockVoice":
 *
 * - "1"        ready at once
 * - "install"  the speech models are missing at first
 * - "error"    the engine does not start until it is installed again
 * - "denied"   ready, but the microphone is blocked
 *
 * While the talk button is held it "hears" the next line of the script; with
 * hands-free on it hears one by itself every now and then. It speaks in tones.
 */
const mode = window.localStorage.getItem("wispos.mockVoice");

const SCRIPT = [
  "Status report", "What needs me", "Open tasks", "Go home", "What time is it", "Switch to Ultron",
  "Summarise what the team finished today and tell me what to look at first", "Switch to Jarvis",
];
const SAMPLE_RATE = 24_000;
const HANDS_FREE_PAUSE_MS = 12_000;

const pause = (milliseconds: number) => new Promise<void>((resolve) => { setTimeout(resolve, milliseconds); });

/** Something with the rhythm and melody of a sentence. */
function hum(text: string, persona: PersonaId, speed: number): Float32Array {
  const syllables = Math.max(2, text.length / 3.2);
  const seconds = syllables / (4.6 * speed);
  const samples = new Float32Array(Math.round(seconds * SAMPLE_RATE));
  let phase = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const age = index / samples.length;
    const syllable = age * syllables;
    phase += (2 * Math.PI * (persona === "ultron" ? 128 : 118) * (1.12 - 0.24 * age + 0.05 * Math.sin(syllable * 2.1))) / SAMPLE_RATE;
    const vowel = 0.5 + 0.5 * Math.sin(Math.floor(syllable) * 1.7);
    let voice = 0;
    for (let partial = 1; partial <= 12; partial += 1) voice += Math.sin(phase * partial) / (1 + Math.abs(partial - 3 - 5 * vowel));
    samples[index] = 0.16 * voice * Math.sin(Math.PI * (syllable % 1)) ** 0.6;
  }
  return samples;
}

class PretendEngine {
  private listening: Extract<EngineRequest, { type: "listen" }>["mode"] = "off";
  private line = 0;
  /** The words being "heard", or null while it is quiet. */
  private heard: { words: string[]; count: number } | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  /** Hands-free: nobody talks without a break. */
  private quietUntil = Date.now() + 4_000;
  private speech = Promise.resolve();
  private spoken = 0;

  constructor(private readonly port: MessagePort) {
    port.onmessage = ({ data }: MessageEvent<EngineRequest>) => this.receive(data);
  }

  private send(event: EngineEvent) {
    this.port.postMessage(event, event.type === "audio" ? [event.pcm.buffer] : []);
  }

  private receive(request: EngineRequest) {
    switch (request.type) {
      case "listen":
        this.listening = request.mode;
        break;
      case "audio":
        // Only sound can start a sentence, so this also shows that the microphone works.
        if (!this.heard && (this.listening === "push-to-talk" || (this.listening === "hands-free" && Date.now() >= this.quietUntil))) this.begin();
        break;
      case "end-turn":
        void this.finish();
        break;
      case "cancel-turn":
        this.quiet();
        this.send({ type: "no-speech" });
        break;
      case "speak": {
        const { spoken } = this;
        this.speech = this.speech.then(() => spoken === this.spoken ? this.speak(request) : undefined);
        break;
      }
      case "cancel-speech":
        this.spoken += 1;
    }
  }

  private begin() {
    const line = SCRIPT[this.line++ % SCRIPT.length]!;
    const handsFree = this.listening === "hands-free";
    const heard = { words: (handsFree ? `${PERSONAS[getCommandPreferences().persona].name}, ${line}` : line).split(" "), count: 0 };
    this.heard = heard;
    this.send({ type: "speech-start" });
    this.timer = setInterval(() => {
      heard.count += 1;
      if (heard.count <= heard.words.length) this.send({ type: "partial", text: heard.words.slice(0, heard.count).join(" ") });
      else if (handsFree) void this.finish();
    }, 180);
  }

  private quiet() {
    clearInterval(this.timer);
    this.heard = null;
    this.quietUntil = Date.now() + HANDS_FREE_PAUSE_MS;
  }

  private async finish() {
    const { heard } = this;
    this.quiet();
    await pause(180);
    this.send(heard?.count ? { type: "final", text: heard.words.join(" "), sttMs: 180 } : { type: "no-speech" });
  }

  private async speak({ id, text, persona, speed }: Extract<EngineRequest, { type: "speak" }>) {
    const { spoken } = this;
    const samples = hum(text, persona, speed);
    const length = SAMPLE_RATE / 4;
    await pause(120);
    for (let seq = 0; seq * length < samples.length; seq += 1) {
      if (spoken !== this.spoken) return;
      this.send({ type: "audio", id, seq, sampleRate: SAMPLE_RATE, pcm: samples.slice(seq * length, (seq + 1) * length), synthMs: 25 });
      await pause(25);
    }
    this.send({ type: "speak-done", id });
  }
}

/** Needs no permission and no device: a murmur that rises and falls. */
function replaceMicrophone() {
  if (!navigator.mediaDevices) return;
  let context: AudioContext | undefined;
  navigator.mediaDevices.getUserMedia = async () => {
    if (mode === "denied") throw new DOMException("Blocked by the pretend engine", "NotAllowedError");
    context ??= new AudioContext();
    void context.resume();
    const destination = new MediaStreamAudioDestinationNode(context);
    const voice = new OscillatorNode(context, { type: "sawtooth", frequency: 150 });
    const level = new GainNode(context, { gain: 0.09 });
    const syllables = new OscillatorNode(context, { frequency: 3.7 });
    syllables.connect(new GainNode(context, { gain: 0.08 })).connect(level.gain);
    voice.connect(level).connect(destination);
    voice.start();
    syllables.start();
    return destination.stream;
  };
}

const SILENT: EngineStatus = { phase: "stopped", progress: null, detail: null, sttDevice: null, ttsDevice: null };
let status: EngineStatus = mode === "install" ? { ...SILENT, phase: "needs-install" } : SILENT;
const listeners = new Set<(status: EngineStatus) => void>();

function change(next: Partial<EngineStatus>) {
  status = { ...SILENT, ...next };
  for (const listener of listeners) listener(status);
}

async function launch() {
  change({ phase: "starting" });
  await pause(500);
  change({ phase: "ready", sttDevice: "Pretend", ttsDevice: "Pretend" });
}

replaceMicrophone();

export const mockBridge: WisposDesktopBridge = {
  version: 1,
  voice: {
    getStatus: async () => status,
    onStatus: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    install: async () => {
      for (let done = 0; done <= 20; done += 1) {
        change({ phase: "installing", progress: done / 20, detail: "Downloading the speech models" });
        await pause(250);
      }
      await launch();
    },
    start: async () => {
      if (mode === "error") change({ phase: "error", detail: "The pretend engine was told to fail." });
      else if (status.phase === "stopped") await launch();
    },
    connect: () => {
      const { port1, port2 } = new MessageChannel();
      new PretendEngine(port1);
      window.postMessage({ type: "wispos:voice-port" }, window.location.origin, [port2]);
    },
  },
};
