import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlayerEvent, PlayerRequest } from "./player-protocol";

const RATE = 48_000;
const BLOCK = 128;

interface Processor {
  port: { onmessage: ((event: { data: PlayerRequest }) => void) | null; postMessage: (event: PlayerEvent) => void };
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

let Player: new () => Processor;
beforeAll(async () => {
  vi.stubGlobal("sampleRate", RATE);
  vi.stubGlobal("AudioWorkletProcessor", class { port = { onmessage: null, postMessage: () => undefined }; });
  vi.stubGlobal("registerProcessor", (_name: string, processor: new () => Processor) => { Player = processor; });
  await import("./voice-player.worklet");
});

let player: Processor;
let events: PlayerEvent[];
beforeEach(() => {
  player = new Player();
  events = [];
  player.port.postMessage = (event) => { events.push(event); };
});

const send = (request: PlayerRequest) => player.port.onmessage!({ data: request });
const tone = (length: number, from = 0, rate = 24_000) =>
  Float32Array.from({ length }, (_value, index) => 0.5 * Math.sin((2 * Math.PI * 300 * (index + from)) / rate));
const audio = (key: string, pcm: Float32Array, voice = 0, pitch = 1): PlayerRequest => ({ type: "audio", key, voice, pcm, sampleRate: 24_000, pitch });

/** Renders `seconds` of both voices. */
function render(seconds: number): [Float32Array, Float32Array] {
  const blocks = Math.ceil((seconds * RATE) / BLOCK);
  const voices: [Float32Array, Float32Array] = [new Float32Array(blocks * BLOCK), new Float32Array(blocks * BLOCK)];
  for (let block = 0; block < blocks; block += 1) {
    const outputs = [[new Float32Array(BLOCK)], [new Float32Array(BLOCK)]];
    player.process([], outputs);
    voices.forEach((voice, index) => voice.set(outputs[index]![0]!, block * BLOCK));
  }
  return voices;
}
const steepest = (samples: Float32Array) => samples.reduce((most, value, index) => index ? Math.max(most, Math.abs(value - samples[index - 1]!)) : most, 0);
const audible = (samples: Float32Array) => samples.reduce((count, value) => count + (Math.abs(value) > 1e-4 ? 1 : 0), 0);

describe("voice player", () => {
  it("plays the pieces of a clip without a seam and reports its start and end", () => {
    send(audio("a", tone(5_000)));
    send(audio("a", tone(5_000, 5_000)));
    send({ type: "end", key: "a" });
    const [voice] = render(0.5);
    expect(events).toEqual([{ type: "started", key: "a" }, { type: "ended", key: "a" }]);
    // 10,000 samples at 24 kHz are 20,000 at 48 kHz.
    expect(Math.abs(audible(voice) - 20_000)).toBeLessThan(200);
    // A 300 Hz tone at half volume never moves faster than 0.02 a sample: a seam would.
    expect(steepest(voice)).toBeLessThan(0.05);
  });

  it("plays clips in order, each on its own voice, and lowers the pitch by playing slower", () => {
    send(audio("a", tone(4_800)));
    send(audio("b", tone(4_800), 1, 0.5));
    send({ type: "end", key: "a" });
    send({ type: "end", key: "b" });
    const [first, second] = render(0.8);
    expect(events.map(({ type, key }) => `${type} ${key}`)).toEqual(["started a", "ended a", "started b", "ended b"]);
    expect(Math.abs(audible(first) - 9_600)).toBeLessThan(200);
    expect(Math.abs(audible(second) - 19_200)).toBeLessThan(300);
    expect(audible(second.subarray(0, 9_600))).toBe(0);
  });

  it("waits for a late piece quietly and carries on with the same clip", () => {
    send(audio("a", tone(2_400)));
    const [before] = render(0.2);
    expect(audible(before.subarray(6_000))).toBe(0);
    send(audio("a", tone(2_400, 2_400)));
    send({ type: "end", key: "a" });
    const [after] = render(0.2);
    expect(audible(after)).toBeGreaterThan(4_000);
    expect(steepest(after)).toBeLessThan(0.05);
    expect(events).toEqual([{ type: "started", key: "a" }, { type: "ended", key: "a" }]);
  });

  it("fades out within 40 ms when stopped, drops what was queued, and can start again", () => {
    send(audio("a", tone(24_000)));
    send(audio("b", tone(24_000)));
    render(0.1);
    send({ type: "stop" });
    send(audio("c", tone(4_800)));
    send({ type: "end", key: "c" });
    const [voice] = render(0.4);
    expect(steepest(voice)).toBeLessThan(0.05);
    expect(events.map(({ type, key }) => `${type} ${key}`)).toEqual(["started a", "started c", "ended c"]);
    // 40 ms of fade and the 200 ms of the new clip.
    expect(audible(voice)).toBeLessThan(0.245 * RATE);
  });

  it("finishes a clip that never had any audio", () => {
    send({ type: "end", key: "a" });
    render(0.01);
    expect(events).toEqual([{ type: "ended", key: "a" }]);
  });
});
