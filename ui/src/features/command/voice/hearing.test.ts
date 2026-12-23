import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { EngineEvent, EngineRequest } from "../contract";
import { MicrophoneError, type MicrophoneEvents } from "./audio/microphone";
import { Hearing, type HearingHost } from "./hearing";

type Heard = Extract<EngineEvent, { type: "speech-start" | "partial" | "final" | "no-speech" }>;

describe("Hearing", () => {
  let sent: string[];
  let commands: string[];
  let microphone: MicrophoneEvents;
  let open: Mock<(deviceId: string | null) => Promise<boolean>>;
  let isOpen: boolean;
  let micLevel: number;
  let speech: HearingHost["speech"];
  let hearing: Hearing;
  const problems = vi.fn();
  const wait = (milliseconds: number) => vi.advanceTimersByTimeAsync(milliseconds);
  const final = (text: string): Heard => ({ type: "final", text, sttMs: 100 });

  beforeEach(async () => {
    vi.useFakeTimers();
    problems.mockClear();
    sent = [];
    commands = [];
    isOpen = false;
    micLevel = 0;
    speech = { audible: false, heardSince: () => "", cancel: vi.fn(), setDucked: vi.fn(), prepare: vi.fn() };
    open = vi.fn(async () => isOpen = true);
    const host: HearingHost = {
      send: (request: EngineRequest) => sent.push(request.type === "listen" ? request.mode : request.type) > 0,
      speech, persona: () => "jarvis", busy: () => false, micLevel: () => micLevel, onChange: vi.fn(),
      onCommand: (text) => { commands.push(text); },
      onStop: () => { commands.push("[stop]"); },
      onAttention: () => { commands.push("[attention]"); },
      onNotHeard: () => { commands.push("[not heard]"); },
      onMicrophoneProblem: problems, onTranscribed: vi.fn(),
    };
    hearing = new Hearing(host, (events) => {
      microphone = events;
      return { open, close: () => { isOpen = false; }, finish: async () => { isOpen = false; }, get isOpen() { return isOpen; } };
    });
    hearing.setConnected(true);
    await wait(0);
    sent = [];
  });
  afterEach(() => {
    hearing.setConnected(false);
    vi.useRealTimers();
  });

  it("opens the microphone only while the button is held, and sends the last syllable", async () => {
    hearing.press();
    await wait(0);
    microphone.onFrame(new Float32Array(512));
    hearing.release();
    microphone.onFrame(new Float32Array(512));
    expect(isOpen).toBe(true);
    await wait(200);
    expect(isOpen).toBe(false);
    microphone.onFrame(new Float32Array(512));
    expect(sent).toEqual(["push-to-talk", "audio", "audio", "end-turn"]);
    hearing.receive(final("Open tasks."));
    expect(commands).toEqual(["Open tasks."]);
    expect(sent[sent.length - 1]).toBe("off");
  });

  it("joins the parts of one long turn", async () => {
    hearing.press();
    await wait(0);
    hearing.receive(final("Write to the team."));
    hearing.receive({ type: "partial", text: "tell them" });
    expect(hearing.partial).toBe("Write to the team. tell them");
    hearing.release();
    await wait(200);
    hearing.receive(final("Tell them we are done."));
    expect(commands).toEqual(["Write to the team. Tell them we are done."]);
  });

  it("keeps two quick turns apart", async () => {
    hearing.press();
    await wait(400);
    hearing.release();
    await wait(200);
    hearing.press();
    hearing.receive(final("Open tasks."));
    expect(commands).toEqual(["Open tasks."]);
    expect(hearing.listening).toBe(true);
    await wait(400);
    hearing.release();
    await wait(200);
    hearing.receive(final("Go home."));
    expect(commands).toEqual(["Open tasks.", "Go home."]);
  });

  it("lets go of a microphone that opens after the button was released", async () => {
    let finish!: () => void;
    open.mockImplementation(() => new Promise<boolean>((resolve) => { finish = () => resolve(isOpen = true); }));
    hearing.press();
    hearing.release();
    finish();
    await wait(0);
    expect(isOpen).toBe(false);
    expect(sent).not.toContain("audio");
    expect(commands).toEqual([]);
  });

  it("tries a blocked microphone again only for a reason", async () => {
    open.mockRejectedValue(new MicrophoneError("busy", null));
    hearing.configure(true, null);
    await wait(5_000);
    expect(open).toHaveBeenCalledTimes(1);
    expect(problems).toHaveBeenCalledExactlyOnceWith("busy");
    expect(await hearing.microphoneOpened()).toBe(false);
    open.mockImplementation(async () => isOpen = true);
    hearing.retry();
    expect(await hearing.microphoneOpened()).toBe(true);
    expect(sent[sent.length - 1]).toBe("hands-free");
  });

  it("shows words only once they are meant for the assistant", async () => {
    hearing.configure(true, null);
    await wait(0);
    hearing.receive({ type: "speech-start" });
    hearing.receive({ type: "partial", text: "we should ask" });
    expect(hearing).toMatchObject({ partial: "", listening: false });
    hearing.receive({ type: "no-speech" });
    hearing.receive({ type: "speech-start" });
    hearing.receive({ type: "partial", text: "jarvis what" });
    expect(hearing).toMatchObject({ partial: "Jarvis what", listening: true, attending: true });
    hearing.receive(final("Jarvis, what needs me?"));
    expect(commands).toEqual(["What needs me?"]);
    expect(hearing.attending).toBe(false);
  });

  describe("over a reply", () => {
    beforeEach(async () => {
      hearing.configure(true, null);
      await wait(0);
      Object.assign(speech, { audible: true });
    });

    it("stops speaking for a voice that stays, and takes its words without the name", async () => {
      micLevel = 0.7;
      hearing.receive({ type: "speech-start" });
      expect(speech.setDucked).toHaveBeenLastCalledWith(true);
      await wait(600);
      expect(speech.cancel).toHaveBeenCalledTimes(1);
      hearing.receive(final("Which ones are they?"));
      expect(commands).toEqual(["Which ones are they?"]);
    });

    it("goes on speaking over an echo, which fades with the speech", async () => {
      // It begins in the pause between two sentences.
      hearing.receive({ type: "speech-start" });
      await wait(200);
      expect(speech.setDucked).not.toHaveBeenCalled();
      micLevel = 0.75;
      await wait(100);
      micLevel = 0.42;
      hearing.receive({ type: "partial", text: "the ages of a" });
      await wait(2_000);
      hearing.receive(final("The ages of a runner."));
      expect(speech.setDucked).toHaveBeenLastCalledWith(false);
      // The next one is caught as it dies away, but how loud it was is known by now.
      micLevel = 0.35;
      hearing.receive({ type: "speech-start" });
      micLevel = 0.42;
      await wait(2_000);
      hearing.receive(final("One is pods."));
      expect(speech.cancel).not.toHaveBeenCalled();
      expect(commands).toEqual([]);
    });

    it("notices a person who joins in with an echo", async () => {
      micLevel = 0.5;
      hearing.receive({ type: "speech-start" });
      await wait(100);
      micLevel = 0.15;
      await wait(1_500);
      micLevel = 0.5;
      await wait(1_000);
      expect(speech.setDucked).toHaveBeenLastCalledWith(false);
      micLevel = 0.72;
      await wait(500);
      expect(speech.cancel).toHaveBeenCalledTimes(1);
    });

    it("obeys a short word that is too brief to stop the speech by itself", async () => {
      micLevel = 0.7;
      hearing.receive({ type: "speech-start" });
      await wait(250);
      micLevel = 0;
      await wait(250);
      expect(speech.cancel).not.toHaveBeenCalled();
      // The recogniser often misses a lone "stop".
      hearing.receive(final("Starburg."));
      expect(commands).toEqual(["[stop]"]);
    });
  });

  it("lets nothing begin to speak while somebody may be answering", async () => {
    hearing.configure(true, null);
    await wait(0);
    hearing.receive({ type: "speech-start" });
    expect(hearing.attending).toBe(false);
    hearing.receive({ type: "no-speech" });
    hearing.openConversation(false);
    hearing.receive({ type: "speech-start" });
    expect(hearing.attending).toBe(true);
    hearing.receive({ type: "no-speech" });
    expect(hearing.attending).toBe(false);
  });

  it("stops waiting for words that never come", async () => {
    hearing.press();
    await wait(1_200);
    hearing.release();
    await wait(9_000);
    expect(commands).toEqual(["[not heard]"]);
    expect(hearing.transcribing).toBe(false);
  });
});
