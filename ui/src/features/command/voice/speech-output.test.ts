import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineRequest } from "../contract";
import type { SpeakerEvents } from "./audio/speaker";
import { SpeechOutput } from "./speech-output";

describe("SpeechOutput", () => {
  let sent: EngineRequest[];
  let connected: boolean;
  let played: string[];
  let speaker: SpeakerEvents;
  let output: SpeechOutput;
  const events = { onChange: vi.fn(), onFinished: vi.fn(), onCancelled: vi.fn(), onFirstAudio: vi.fn() };
  const requests = () => sent.flatMap((request) => request.type === "speak" ? [request] : []);
  const deliver = (id: string) => output.receive({ type: "audio", id, seq: 0, sampleRate: 24_000, pcm: new Float32Array(4), synthMs: 1 });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    sent = [];
    played = [];
    connected = true;
    output = new SpeechOutput((request) => {
      if (connected) sent.push(request);
      return connected;
    }, events, (created) => {
      speaker = created;
      return {
        prepare: vi.fn(), stop: vi.fn(), rest: vi.fn(), setDucked: vi.fn(), setVolume: vi.fn(), finish: vi.fn(),
        play: (key) => { played.push(key); },
      };
    });
  });
  afterEach(() => { vi.useRealTimers(); });

  it("sends each sentence as a request of its own", () => {
    expect(output.say(["All is well.", "Shall I go on?"], "jarvis", 1)).toBe(true);
    expect(requests()).toEqual([
      expect.objectContaining({ text: "All is well.", last: true }), expect.objectContaining({ text: "Shall I go on?", last: true }),
    ]);
    expect(new Set(requests().map(({ id }) => id)).size).toBe(2);
  });

  it("is audible from the first sound to the end of the last sentence", async () => {
    output.say(["One.", "Two."], "jarvis", 1);
    const [first, second] = requests();
    expect(output).toMatchObject({ busy: true, audible: false });
    await vi.advanceTimersByTimeAsync(180);
    deliver(first!.id);
    speaker.onStarted(first!.id);
    expect(events.onFirstAudio).toHaveBeenCalledExactlyOnceWith(180);
    expect(output.audible).toBe(true);
    speaker.onEnded(first!.id);
    expect(events.onFinished).not.toHaveBeenCalled();
    speaker.onStarted(second!.id);
    speaker.onEnded(second!.id);
    expect(events.onFinished).toHaveBeenCalledTimes(1);
    expect(output.busy).toBe(false);
  });

  it("remembers what a microphone may have picked up, for as long as the room echoes", async () => {
    output.say(["The memo is ready."], "jarvis", 1);
    const { id } = requests()[0]!;
    speaker.onStarted(id);
    expect(output.heardSince(performance.now())).toBe("The memo is ready.");
    speaker.onEnded(id);
    await vi.advanceTimersByTimeAsync(300);
    expect(output.heardSince(performance.now())).toBe("The memo is ready.");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(output.heardSince(performance.now())).toBe("");
  });

  it("drops the audio of a cancelled sentence", () => {
    output.say(["One."], "jarvis", 1);
    const { id } = requests()[0]!;
    output.cancel();
    expect(sent[sent.length - 1]).toEqual({ type: "cancel-speech" });
    expect(events.onCancelled).toHaveBeenCalledTimes(1);
    deliver(id);
    expect(played).toEqual([]);
    expect(events.onFinished).not.toHaveBeenCalled();
  });

  it("gives up on an engine that delivers nothing", async () => {
    output.say(["One."], "jarvis", 1);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(output.busy).toBe(false);
    expect(events.onFinished).toHaveBeenCalledTimes(1);
  });

  it("says nothing without an engine", () => {
    connected = false;
    expect(output.say(["One."], "jarvis", 1)).toBe(false);
    expect(output.busy).toBe(false);
  });
});
