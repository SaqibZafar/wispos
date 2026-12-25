import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommanderExchange } from "@paperclipai/shared";
import { ApiError } from "@/api/client";
import type { EngineEvent, EngineRequest } from "../contract";
import { DEFAULT_COMMAND_PREFERENCES, updateCommandPreferences } from "../preferences";
import { Assistant } from "./assistant";
import type { MicrophoneEvents } from "./audio/microphone";
import type { SpeakerEvents } from "./audio/speaker";
import { FakeCommander } from "./brain/fake-commander";
import type { AssistantApp } from "./brain/local-commands";
import { PERSONA_COPY } from "./copy";
import { NO_ENGINE, type EngineLinkEvents } from "./engine-link";

const wisp = PERSONA_COPY.wisp;
const START = Date.parse("2026-12-24T14:05:00");

class FakeLink {
  sent: EngineRequest[] = [];
  start = vi.fn();
  stop = vi.fn();
  install = vi.fn();
  constructor(readonly events: EngineLinkEvents) {}
  send(request: EngineRequest) {
    this.sent.push(request);
    return true;
  }
}

class FakeSpeaker {
  analyser = null;
  prepare = vi.fn();
  stop = vi.fn();
  rest = vi.fn();
  setDucked = vi.fn();
  setVolume = vi.fn();
  constructor(readonly events: SpeakerEvents) {}
  play(key: string) { this.events.onStarted(key); }
  finish(key: string) { this.events.onEnded(key); }
}

class FakeMicrophone {
  analyser: AnalyserNode | null = null;
  isOpen = false;
  constructor(readonly events: MicrophoneEvents) {}
  async open() { this.isOpen = true; return true; }
  async finish() { this.isOpen = false; }
  close() { this.isOpen = false; }
}

let link: FakeLink;
let speaker: FakeSpeaker;
let server: FakeCommander;
let assistant: Assistant;
let app: AssistantApp;

const view = () => assistant.view.get();
const wait = (milliseconds: number) => vi.advanceTimersByTimeAsync(milliseconds);
const settle = () => wait(70);
const engine = (event: EngineEvent) => link.events.onEvent(event);
const lastTurn = () => view().turns[view().turns.length - 1];
const lastLine = () => lastTurn()?.text;
const lines = () => view().turns.map(({ text }) => text);
const spoken = () => link.sent.flatMap((request) => request.type === "speak" ? [request.text] : []);
let heard = 0;
const hearEverything = () => {
  const requests = link.sent.filter((request) => request.type === "speak");
  for (const { id } of requests.slice(heard)) {
    engine({ type: "audio", id, seq: 0, sampleRate: 24_000, pcm: new Float32Array(8), synthMs: 1 });
    engine({ type: "speak-done", id });
  }
  heard = requests.length;
};
/** The engine starts on the next sentence and keeps talking. */
const startTalking = () => {
  const next = link.sent.filter((request) => request.type === "speak")[heard];
  if (next) engine({ type: "audio", id: next.id, seq: 0, sampleRate: 24_000, pcm: new Float32Array(8), synthMs: 1 });
};
const ask = async (text = "Draft the launch memo") => {
  view().submit(text);
  await settle();
};
/** The commander writes, and the first words are being read out. */
const readingAloud = async () => {
  server.write("The memo is under way. It covers the launch. ");
  await settle();
  startTalking();
  await settle();
};

beforeEach(async () => {
  vi.useFakeTimers({ now: START });
  updateCommandPreferences(DEFAULT_COMMAND_PREFERENCES);
  server = new FakeCommander();
  heard = 0;
  assistant = new Assistant({
    link: (events) => link = new FakeLink(events),
    speaker: (events) => speaker = new FakeSpeaker(events),
    microphone: (events) => new FakeMicrophone(events),
    commander: server,
  });
  app = {
    accountId: "user-1", company: { id: "company-1", name: "Acme" }, loading: false, problem: null, microphoneInUse: false,
    place: () => "/ACM/command", open: vi.fn(), back: vi.fn(), openSetup: vi.fn(),
  };
  assistant.setApp(app);
  assistant.start(null);
  link.events.onState({ ...NO_ENGINE, availability: "ready" });
  await settle();
});

afterEach(() => {
  assistant.stop();
  vi.useRealTimers();
});

describe("Stop, by the situation", () => {
  it("only silences while an answer is read aloud, and stops the work the next time", async () => {
    await ask();
    await readingAloud();
    expect(view().phase).toBe("speaking");

    view().interrupt();
    await settle();
    expect(speaker.stop).toHaveBeenCalled();
    expect(server.stopped).toEqual([]);
    expect(view().working).toBe(true);

    view().interrupt();
    await settle();
    expect(server.stopped).toEqual([server.latest]);
    expect(lines()).toEqual(["Draft the launch memo", "The memo is under way. It covers the launch. ", wisp.stopped]);
    expect(view().working).toBe(false);
  });

  it("says “Stopping” until the server has stopped it, and confirms it", async () => {
    let confirm!: (exchange: CommanderExchange) => void;
    server.stop = vi.fn(() => new Promise<CommanderExchange>((resolve) => { confirm = resolve; }));
    await ask();
    await wait(2_500);
    expect(wisp.acknowledge).toContain(lastLine());
    startTalking();

    view().interrupt();
    await settle();
    expect(lastTurn()).toMatchObject({ text: wisp.stopping, live: true });
    expect(lines().filter((line) => wisp.acknowledge.includes(line))).toEqual([]);
    expect(view().stopping).toBe(true);
    expect(view().phase).not.toBe("speaking");
    server.step({ id: "s1", label: "Reading the tasks of Acme", status: "running", looksUp: true });
    await settle();
    expect(lines().filter((line) => wisp.look.includes(line))).toEqual([]);

    confirm(server.end(server.latest, { status: "stopped" }));
    await settle();
    expect(lastTurn()).toMatchObject({ text: wisp.stopped, live: false });
    expect(spoken()[spoken().length - 1]).toBe(wisp.stopped);
    expect(view()).toMatchObject({ stopping: false, working: false });
  });

  it("stops the request, not only the word that it is looking", async () => {
    await ask();
    server.step({ id: "s1", label: "Reading the tasks of Acme", status: "running", looksUp: true });
    await settle();
    expect(wisp.look).toContain(lastLine());
    startTalking();
    await settle();
    expect(view().phase).toBe("speaking");
    view().interrupt();
    await settle();
    expect(server.stopped).toEqual([server.latest]);
    expect(lines()).toEqual(["Draft the launch memo", wisp.stopped]);
  });

  it("stops what works in the background once nobody waits for it", async () => {
    await ask();
    view().silence();
    await settle();
    expect(view()).toMatchObject({ phase: "idle", working: true });
    view().interrupt();
    await settle();
    expect(server.stopped).toEqual([server.latest]);
    expect(lastLine()).toBe(wisp.stopped);
  });

  it("stops the background work from the bar's button", async () => {
    await ask();
    await readingAloud();
    view().stopWork();
    await settle();
    expect(server.stopped).toEqual([server.latest]);
  });

  it("stops a question that waits behind another, too", async () => {
    await ask();
    await ask("And write the press release");
    view().interrupt();
    await settle();
    expect(server.stopped).toHaveLength(2);
    expect(lastLine()).toBe(wisp.stopped);
  });
});

describe("Stop, by its words", () => {
  it("keeps to the voice for “stop talking”, and the work goes on in the background", async () => {
    await ask();
    await readingAloud();
    view().submit("Stop talking");
    await settle();
    expect(server.stopped).toEqual([]);
    expect(view().working).toBe(true);
  });

  it("stops the voice and the awaited work for “cancel that”, even while words are read", async () => {
    await ask();
    await readingAloud();
    view().submit("Cancel that");
    await settle();
    expect(server.stopped).toEqual([server.latest]);
    expect(lastLine()).toBe(wisp.stopped);
  });

  it("stops all the work on an explicit order while something is read", async () => {
    await ask();
    await readingAloud();
    view().submit("Stop everything");
    await settle();
    expect(server.stopped).toEqual([server.latest]);
  });

  it("asks about the agents once its own work has stopped, and hands the order on after a yes", async () => {
    await ask();
    view().submit("Wisp, stop everything");
    await settle();
    expect(server.stopped).toEqual([server.latest]);
    expect(lastLine()).toBe(`${wisp.stopped} ${wisp.agentsToo}`);
    expect(server.asked).toHaveLength(1);
    view().submit("Yes");
    await settle();
    expect(server.asked.map(({ text }) => text)).toEqual(["Draft the launch memo", "Stop everything"]);
  });

  it("leaves the agents alone after a no, and after an order that was only about its own work", async () => {
    await ask();
    view().submit("Stop everything");
    await settle();
    view().submit("No");
    await settle();
    expect(lastLine()).toBe(wisp.declined);
    await ask();
    view().submit("Cancel the request");
    await settle();
    expect(lastLine()).toBe(wisp.stopped);
    expect(server.asked).toHaveLength(2);
  });

  it("hands an order to stop to the commander when it has nothing of its own to stop, because agents may be working", async () => {
    view().submit("Wisp, stop everything");
    await settle();
    expect(lines()).toEqual(["Wisp, stop everything"]);
    expect(server.asked.map(({ text }) => text)).toEqual(["Stop everything"]);
  });

  it("passes on what only begins with stop, and leaves agents to the commander", async () => {
    await ask("Stop the deployment");
    await ask("Stop Friday");
    await ask("Stop all the agents");
    expect(server.asked.map(({ text }) => text)).toEqual(["Stop the deployment", "Stop Friday", "Stop all the agents"]);
    expect(server.stopped).toEqual([]);
  });
});

describe("Stop, before the server has the question", () => {
  it("never sends the question afterwards, and says that it stopped", async () => {
    server.down = true;
    await ask("Pause every agent in Acme");
    await wait(3_000);
    // The word that WispOS does not answer is heard, so the Stop is not only for the voice.
    hearEverything();
    await settle();
    view().interrupt();
    await settle();
    expect(lastLine()).toBe(wisp.stopped);
    expect(view()).toMatchObject({ working: false, stopping: false });
    server.down = false;
    await wait(10_000);
    expect(server.asked).toEqual([]);
    expect(lines()).toEqual(["Pause every agent in Acme", wisp.stopped]);
    expect(spoken()).toContain(wisp.unreachable);
  });

  it("stops a question on the server that was already on its way", async () => {
    let arrive!: () => void;
    const take = server.ask;
    server.ask = vi.fn((input) => new Promise<CommanderExchange>((resolve) => { arrive = () => resolve(take(input)); }));
    await ask("Pause every agent in Acme");
    view().interrupt();
    await settle();
    expect(view().stopping).toBe(true);
    arrive();
    await settle();
    expect(server.stopped).toEqual([server.latest]);
    expect(server.exchanges.get(server.latest)?.status).toBe("stopped");
    expect(lastLine()).toBe(wisp.stopped);
    expect(view()).toMatchObject({ working: false, stopping: false });
  });
});

describe("when stopping does not go to plan", () => {
  it("says why it could not be stopped", async () => {
    server.refuseStop = new ApiError("The engine did not answer.", 500, { error: "The engine did not answer." });
    await ask();
    view().interrupt();
    await settle();
    expect(lastLine()).toBe("I couldn't stop that. The engine did not answer.");
    expect(view().stopping).toBe(false);

    server.refuseStop = null;
    hearEverything();
    await settle();
    view().interrupt();
    await settle();
    expect(server.stopped).toHaveLength(2);
    expect(lastLine()).toBe(wisp.stopped);
    expect(view().working).toBe(false);
  });

  it("stops it with “Stop everything” after a Stop that failed, instead of asking the commander", async () => {
    server.refuseStop = new ApiError("The engine did not answer.", 500, { error: "The engine did not answer." });
    await ask();
    view().interrupt();
    await settle();
    server.refuseStop = null;
    view().submit("Stop everything");
    await settle();
    expect(server.stopped).toHaveLength(2);
    expect(server.asked.map(({ text }) => text)).toEqual(["Draft the launch memo"]);
    expect(lastLine()).toBe(`${wisp.stopped} ${wisp.agentsToo}`);
  });

  it("can be repeated when WispOS did not answer the Stop, and the repeat reaches the server", async () => {
    await ask();
    server.down = true;
    view().interrupt();
    await settle();
    expect(lastLine()).toMatch(/^I couldn't stop that\. /);
    server.down = false;
    hearEverything();
    await settle();
    view().interrupt();
    await settle();
    expect(server.stopped).toEqual([server.latest]);
    expect(lastLine()).toBe(wisp.stopped);
  });

  it("shows an answer that was finished before the Stop arrived, without reading it aloud", async () => {
    let confirm!: (exchange: CommanderExchange) => void;
    server.stop = vi.fn(() => new Promise<CommanderExchange>((resolve) => { confirm = resolve; }));
    await ask();
    view().interrupt();
    server.write("The memo is ready.");
    confirm(server.end());
    await settle();
    expect(lines().slice(-2)).toEqual(["The memo is ready.", wisp.tooLate]);
    expect(spoken()).toEqual(["Too late to stop.", "The answer is on screen."]);
  });

  it("goes on when the organization changes, and stops nothing", async () => {
    await ask();
    app = { ...app, company: { id: "company-2", name: "Globex" } };
    assistant.setApp(app);
    await settle();
    expect(view().working).toBe(true);
    expect(server.stopped).toEqual([]);
  });
});
