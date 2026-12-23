// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineEvent, EngineStatus, WisposDesktopBridge } from "../contract";
import { EngineLink, type EngineState } from "./engine-link";

const status = (phase: EngineStatus["phase"], over: Partial<EngineStatus> = {}): EngineStatus =>
  ({ phase, progress: null, detail: null, sttDevice: null, ttsDevice: null, ...over });

class FakePort extends EventTarget {
  onmessage: ((event: MessageEvent) => void) | null = null;
  readonly sent: unknown[] = [];
  closed = false;
  postMessage(message: unknown) { this.sent.push(message); }
  close() { this.closed = true; }
}

const deliver = (port: FakePort, source: unknown = window) => {
  const event = new Event("message");
  Object.assign(event, { data: { type: "wispos:voice-port" }, ports: [port] });
  Object.defineProperty(event, "source", { value: source });
  window.dispatchEvent(event);
};

describe("EngineLink", () => {
  let push: (next: EngineStatus) => void;
  let voice: { [Key in keyof WisposDesktopBridge["voice"]]: ReturnType<typeof vi.fn> };
  let states: EngineState[];
  let events: EngineEvent[];
  let link: EngineLink;
  const availability = () => states[states.length - 1]?.availability;

  beforeEach(() => {
    vi.useFakeTimers();
    states = [];
    events = [];
    voice = {
      getStatus: vi.fn(async () => status("stopped")),
      onStatus: vi.fn((listener: typeof push) => { push = listener; return () => undefined; }),
      install: vi.fn(async () => undefined), start: vi.fn(async () => undefined), connect: vi.fn(),
    };
    link = new EngineLink({ onState: (state) => { states.push(state); }, onEvent: (event) => { events.push(event); } });
  });
  const start = () => link.start({ version: 1, voice } as unknown as WisposDesktopBridge);
  afterEach(() => {
    link.stop();
    vi.useRealTimers();
  });

  it("is unsupported in a plain browser", () => {
    link.start(null);
    expect(availability()).toBe("unsupported");
  });

  it("starts a stopped engine and is ready only once the channel is open", async () => {
    start();
    await vi.advanceTimersByTimeAsync(0);
    expect(voice.start).toHaveBeenCalledTimes(1);
    push(status("ready", { sttDevice: "cpu" }));
    expect(voice.connect).toHaveBeenCalledTimes(1);
    expect(availability()).toBe("starting");
    expect(link.send({ type: "cancel-speech" })).toBe(false);

    const port = new FakePort();
    deliver(new FakePort(), null);
    expect(availability()).toBe("starting");
    deliver(port);
    expect(states[states.length - 1]).toMatchObject({ availability: "ready", sttDevice: "cpu" });
    expect(link.send({ type: "cancel-speech" })).toBe(true);
    port.onmessage?.({ data: { type: "speech-start" } } as MessageEvent);
    expect(events).toEqual([{ type: "speech-start" }]);

    link.stop();
    expect(port.closed).toBe(true);
    expect(availability()).toBe("starting");
  });

  it("connects again after the engine restarts, and ignores the old channel", async () => {
    start();
    push(status("ready"));
    const first = new FakePort();
    deliver(first);
    push(status("stopped"));
    expect(first.closed).toBe(true);
    expect(availability()).toBe("starting");
    await vi.advanceTimersByTimeAsync(0);
    expect(voice.start).toHaveBeenCalledTimes(1);
    push(status("ready"));
    deliver(new FakePort());
    expect(availability()).toBe("ready");
    expect(voice.connect).toHaveBeenCalledTimes(2);
  });

  it("asks again when the channel closes or never arrives", async () => {
    start();
    push(status("ready"));
    await vi.advanceTimersByTimeAsync(4_100);
    expect(voice.connect).toHaveBeenCalledTimes(2);
    const port = new FakePort();
    deliver(port);
    port.dispatchEvent(new Event("close"));
    expect(availability()).toBe("starting");
    await vi.advanceTimersByTimeAsync(0);
    expect(voice.connect).toHaveBeenCalledTimes(3);
  });

  it("slows down when the engine keeps stopping, and leaves an error alone", async () => {
    start();
    for (let index = 0; index < 4; index += 1) {
      push(status("stopped"));
      await vi.advanceTimersByTimeAsync(400);
    }
    expect(voice.start).toHaveBeenCalledTimes(1);
    push(status("error", { detail: "No memory" }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(voice.start).toHaveBeenCalledTimes(1);
    expect(states[states.length - 1]).toMatchObject({ availability: "error", detail: "No memory" });
  });

  it("reports install progress", () => {
    start();
    push(status("installing", { progress: 0.4, detail: "Voice model" }));
    expect(states[states.length - 1]).toMatchObject({ availability: "installing", installProgress: 0.4, detail: "Voice model" });
  });
});
