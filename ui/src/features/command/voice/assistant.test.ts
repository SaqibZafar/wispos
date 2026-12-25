import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommanderConfirmation, CommanderFailure } from "@paperclipai/shared";
import { ApiError } from "@/api/client";
import type { EngineEvent, EngineRequest } from "../contract";
import { DEFAULT_COMMAND_PREFERENCES, getCommandPreferences, updateCommandPreferences } from "../preferences";
import { Assistant } from "./assistant";
import { MicrophoneError, type MicrophoneEvents } from "./audio/microphone";
import type { SpeakerEvents } from "./audio/speaker";
import { FakeCommander } from "./brain/fake-commander";
import type { AssistantApp } from "./brain/local-commands";
import { ENGINE_COPY, MICROPHONE_COPY, PERSONA_COPY } from "./copy";
import { NO_ENGINE, type EngineLinkEvents } from "./engine-link";
import { FOLLOW_UP_MS } from "./logic/listening";

const wisp = PERSONA_COPY.wisp;
const ultron = PERSONA_COPY.ultron;
const START = Date.parse("2026-12-24T14:05:00");

class FakeLink {
  sent: EngineRequest[] = [];
  connected = false;
  start = vi.fn();
  stop = vi.fn();
  install = vi.fn();
  constructor(readonly events: EngineLinkEvents) {}
  send(request: EngineRequest) {
    if (this.connected) this.sent.push(request);
    return this.connected;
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
  problem: MicrophoneError | null = null;
  constructor(readonly events: MicrophoneEvents) {}
  async open() {
    if (this.problem) throw this.problem;
    this.isOpen = true;
    return true;
  }
  async finish() { this.isOpen = false; }
  close() { this.isOpen = false; }
}

let link: FakeLink;
let speaker: FakeSpeaker;
let microphone: FakeMicrophone;
let server: FakeCommander;
let assistant: Assistant;
let app: AssistantApp;

const view = () => assistant.view.get();
const wait = (milliseconds: number) => vi.advanceTimersByTimeAsync(milliseconds);
const settle = () => wait(70);
const engine = (event: EngineEvent) => link.events.onEvent(event);
const lines = () => view().turns.map(({ role, text }) => `${role === "operator" ? ">" : "<"} ${text}`);
const lastLine = () => view().turns[view().turns.length - 1]?.text;

/** What was sent to be spoken, in order. */
const spoken = () => link.sent.flatMap((request) => request.type === "speak" ? [request.text] : []);
/** The engine delivers one sentence, and it is heard to its end. */
const play = (id: string) => {
  engine({ type: "audio", id, seq: 0, sampleRate: 24_000, pcm: new Float32Array(8), synthMs: 1 });
  engine({ type: "speak-done", id });
};
let heard = 0;
const hearEverything = () => {
  const requests = link.sent.filter((request) => request.type === "speak");
  for (const { id } of requests.slice(heard)) play(id);
  heard = requests.length;
};
/** The engine starts on the next sentence and keeps talking. */
const startTalking = () => {
  const next = link.sent.filter((request) => request.type === "speak")[heard];
  if (next) engine({ type: "audio", id: next.id, seq: 0, sampleRate: 24_000, pcm: new Float32Array(8), synthMs: 1 });
};
const setApp = (over: Partial<AssistantApp>) => {
  app = { ...app, ...over };
  assistant.setApp(app);
};
/** The microphone hears a steady voice. */
const raiseVoice = () => {
  microphone.analyser = { fftSize: 1_024, getFloatTimeDomainData: (samples: Float32Array) => { samples.fill(0.1); } } as AnalyserNode;
};
/** Somebody in the room says something, with hands-free on. */
const overhear = async (text: string) => {
  engine({ type: "speech-start" });
  engine({ type: "partial", text });
  engine({ type: "final", text, sttMs: 90 });
  await settle();
};
const ask = async (text = "Draft the launch memo") => {
  view().submit(text);
  await settle();
};
/** The commander writes, and the page receives it. */
const write = async (text: string) => {
  server.write(text);
  await settle();
};
const end = async (over: Parameters<FakeCommander["end"]>[1] = {}) => {
  server.end(server.latest, over);
  await settle();
};
const failure = (over: Partial<CommanderFailure>): CommanderFailure => ({ code: "failed", engine: "claude", message: "It broke.", retryAt: null, ...over });
const confirmation = (over: Partial<CommanderConfirmation> = {}): CommanderConfirmation => ({
  id: "c0000000-0000-4000-8000-000000000001", action: "Delete the project Website in Acme?", detail: null, dangerous: true, decision: null, ...over,
});

const createAssistant = async () => {
  assistant?.stop();
  heard = 0;
  assistant = new Assistant({
    link: (events) => link = new FakeLink(events),
    speaker: (events) => speaker = new FakeSpeaker(events),
    microphone: (events) => microphone = new FakeMicrophone(events),
    commander: server,
  });
  assistant.setApp(app);
  assistant.start(null);
  link.connected = true;
  link.events.onState({ ...NO_ENGINE, availability: "ready", sttDevice: "GPU" });
  await settle();
};

beforeEach(async () => {
  vi.useFakeTimers({ now: START });
  updateCommandPreferences(DEFAULT_COMMAND_PREFERENCES);
  server = new FakeCommander();
  app = {
    accountId: "user-1", company: { id: "company-1", name: "Acme" }, loading: false, problem: null, microphoneInUse: false,
    place: () => "/ACM/command", open: vi.fn(), back: vi.fn(), openSetup: vi.fn(), commanderChanged: vi.fn(),
  };
  await createAssistant();
});

afterEach(() => {
  assistant.stop();
  vi.useRealTimers();
});

const handsFree = async () => {
  updateCommandPreferences({ handsFree: true });
  assistant.configure();
  await settle();
};

describe("local commands", () => {
  it("answers a typed command by itself, on screen and aloud", async () => {
    view().submit("What time is it?");
    await settle();
    expect(lines()).toEqual(["> What time is it?", "< It's 2:05 pm."]);
    expect(spoken()).toEqual(["It's 2:05 pm."]);
    expect(server.asked).toEqual([]);
    expect(view().phase).toBe("thinking");
    startTalking();
    await settle();
    expect(view()).toMatchObject({ phase: "speaking", stats: { sttDevice: "GPU" } });
    hearEverything();
    await settle();
    expect(view().phase).toBe("idle");
  });

  it("takes only a leading name off a typed request", async () => {
    view().submit("Wisp, rename the agent Wisp");
    view().submit("Hello Wisp");
    await settle();
    expect(server.asked.map(({ text }) => text)).toEqual(["Rename the agent Wisp"]);
    expect(lines()).toContain("> Hello Wisp");
    expect(lastLine()).toBe(wisp.greeting("afternoon"));
  });

  it("leaves the choice of persona to the settings, and opens them", async () => {
    view().submit("switch to ultron");
    await settle();
    expect(getCommandPreferences().persona).toBe("wisp");
    expect(lastLine()).toBe(wisp.personaInSettings("Ultron"));
    expect(app.open).toHaveBeenCalledWith("/company/settings/interface");
    view().submit("Switch to Wisp mode");
    await settle();
    expect(lastLine()).toBe(wisp.alreadyHere);

    updateCommandPreferences({ persona: "ultron" });
    setApp({ company: null });
    view().submit("I want to talk to Wisp");
    await settle();
    expect(lastLine()).toBe(ultron.personaInSettings("Wisp"));
    expect(app.open).toHaveBeenLastCalledWith("/instance/settings/interface");
    expect(server.asked).toEqual([]);
  });

  it("opens its own page by its name, with or without an organization", async () => {
    view().submit("Open Ultron");
    await settle();
    expect(app.open).toHaveBeenLastCalledWith("/commander");
    expect(lastLine()).toBe("Opening my own page.");
    setApp({ company: null });
    view().submit("Show me your soul");
    await settle();
    expect(app.open).toHaveBeenLastCalledWith("/instance/commander");
  });

  it("claims to listen only once the microphone is open", async () => {
    view().submit("turn on hands-free");
    await settle();
    expect(lastLine()).toBe(wisp.handsFree(true));
    view().submit("stop listening");
    await settle();
    expect(microphone.isOpen).toBe(false);

    microphone.problem = new MicrophoneError("denied", null);
    view().submit("turn on hands-free");
    await settle();
    expect(lastLine()).toBe(MICROPHONE_COPY.denied);
    expect(view().detail).toBe(MICROPHONE_COPY.denied);
  });

  it("works without an engine, in writing", async () => {
    link.connected = false;
    link.events.onState(NO_ENGINE);
    view().submit("What time is it?");
    await settle();
    expect(lastLine()).toBe("It's 2:05 pm.");
    expect(view().phase).toBe("idle");
    view().submit("speak louder");
    await settle();
    expect(lastLine()).toBe(ENGINE_COPY.unsupported);
    view().startListening();
    view().startListening();
    await settle();
    expect(lines().filter((line) => line === `< ${ENGINE_COPY.unsupported}`)).toHaveLength(1);
  });

  it("offers the setup for what lives in an organization when there is none", async () => {
    setApp({ company: null });
    view().submit("Open the tasks");
    await settle();
    expect(lastLine()).toBe(wisp.noCompany);
    view().submit("yes please");
    await settle();
    expect(app.openSetup).toHaveBeenCalledTimes(1);
  });
});

describe("listening", () => {
  it("takes a command while the button is held", async () => {
    view().startListening();
    await settle();
    expect(view()).toMatchObject({ phase: "listening", attending: true, micOn: true });
    engine({ type: "speech-start" });
    engine({ type: "partial", text: "what time" });
    await settle();
    expect(view().partial).toBe("What time");
    view().stopListening();
    await wait(200);
    expect(link.sent).toContainEqual({ type: "end-turn" });
    expect(view()).toMatchObject({ phase: "thinking", micOn: false });
    engine({ type: "final", text: "What time is it?", sttMs: 120 });
    await settle();
    expect(lines()).toEqual(["> What time is it?", "< It's 2:05 pm."]);
    expect(view()).toMatchObject({ partial: "", stats: { sttMs: 120 } });
  });

  it("answers to its name, then for a while without it", async () => {
    await handsFree();
    await overhear("What time is it?");
    expect(view().turns).toEqual([]);
    await overhear("Wisp, what time is it?");
    expect(lines()).toEqual(["> What time is it?", "< It's 2:05 pm."]);
    hearEverything();
    await settle();
    expect(view()).toMatchObject({ phase: "listening", attending: false });

    await wait(FOLLOW_UP_MS / 2);
    await overhear("And what day is it?");
    expect(lastLine()).toBe("It's Thursday 24 December.");
    hearEverything();
    await wait(FOLLOW_UP_MS + 100);
    expect(view().phase).toBe("idle");
    await overhear("What day is it?");
    expect(view().turns).toHaveLength(4);
  });

  it("lets the operator go on after an answer of the commander without the name", async () => {
    await handsFree();
    await overhear("Wisp, what needs me?");
    await write("Nothing needs you.");
    await end();
    hearEverything();
    await settle();
    await overhear("And how is Globex doing?");
    expect(server.asked.map(({ text }) => text)).toEqual(["What needs me?", "And how is Globex doing?"]);
  });

  it("takes what follows the name after a short pause, without a word in between", async () => {
    await handsFree();
    await overhear("Hey Wisp.");
    await overhear("What needs me today?");
    expect(server.asked.map(({ text }) => text)).toEqual(["What needs me today?"]);
    await wait(1_000);
    expect(spoken()).toEqual([]);
  });

  it("reads an answer that comes right after its name was said, instead of asking what is wanted", async () => {
    await handsFree();
    await ask();
    await overhear("Hey Wisp.");
    server.write("The memo is ready.");
    await end();
    expect(lastLine()).toBe("The memo is ready.");
    expect(spoken()).toEqual([]);
    await wait(400);
    expect(spoken()).toEqual(["The memo is ready."]);
    expect(link.sent.filter((request) => request.type === "cancel-speech")).toEqual([]);
  });

  it("lets go of the open conversation when the button says stop", async () => {
    await handsFree();
    await overhear("Wisp");
    expect(view().phase).toBe("listening");
    await wait(400);
    expect(spoken()).toEqual([expect.toBeOneOf([...wisp.attention])]);
    expect(view().passing).toBe(spoken()[0]);
    hearEverything();
    await settle();
    expect(view()).toMatchObject({ phase: "listening", passing: null, turns: [] });
    view().stopListening();
    await settle();
    expect(view().phase).toBe("idle");
  });

  it("falls silent when it is spoken over, and not because others are talking", async () => {
    await handsFree();
    engine({ type: "speech-start" });
    view().submit("Help");
    await settle();
    startTalking();
    engine({ type: "partial", text: "so I told her about the car" });
    expect(speaker.stop).not.toHaveBeenCalled();
    engine({ type: "no-speech" });

    raiseVoice();
    engine({ type: "speech-start" });
    expect(speaker.setDucked).toHaveBeenLastCalledWith(true);
    await wait(300);
    engine({ type: "partial", text: "actually open my tasks" });
    expect(speaker.stop).toHaveBeenCalledTimes(1);
    engine({ type: "final", text: "Actually, open my tasks.", sttMs: 80 });
    await settle();
    expect(app.open).toHaveBeenCalledWith("/issues");
  });

  it("does not take its own voice for the operator's", async () => {
    await handsFree();
    view().submit("Help");
    await settle();
    startTalking();
    await overhear(spoken()[0]!);
    expect(speaker.stop).not.toHaveBeenCalled();
    expect(view().turns).toHaveLength(2);
  });

  it("asks again when it understood nothing", async () => {
    view().startListening();
    await wait(1_500);
    view().stopListening();
    await wait(200);
    engine({ type: "no-speech" });
    await settle();
    expect(spoken()).toEqual([wisp.notHeard]);
    expect(view().turns).toEqual([]);
  });

  it("leaves the microphone to a voice call", async () => {
    await handsFree();
    expect(microphone.isOpen).toBe(true);
    setApp({ microphoneInUse: true });
    expect(microphone.isOpen).toBe(false);
    setApp({ microphoneInUse: false });
    await settle();
    expect(microphone.isOpen).toBe(true);
  });
});

describe("talk in the room", () => {
  const TALK = "Okay, come on, put some of your pockets in the light too";
  /** Hands-free is on, and the commander has just answered a spoken question. */
  const inConversation = async (answer = "Nothing needs you.") => {
    await handsFree();
    await overhear("Wisp, what needs me?");
    expect(server.asked.at(-1)).toMatchObject({ named: true });
    await write(answer);
    await end();
    hearEverything();
    await settle();
    expect(view().phase).toBe("listening");
  };

  it("leaves nothing of words that were meant for somebody else, and says nothing to them", async () => {
    await inConversation();
    await overhear(TALK);
    expect(server.asked.at(-1)).toMatchObject({ text: TALK, named: false });
    expect(lastLine()).toBe(TALK);
    expect(view().phase).toBe("thinking");
    // Not even that it is on its way.
    await wait(3_000);
    await end({ status: "overheard" });
    expect(lines()).toEqual(["> What needs me?", "< Nothing needs you."]);
    expect(spoken()).toEqual(["Nothing needs you."]);
    expect(view()).toMatchObject({ phase: "listening", working: false });
    await wait(FOLLOW_UP_MS);
    expect(view().phase).toBe("idle");
    expect(app.commanderChanged).toHaveBeenCalledTimes(1);
  });

  /** The commander has just asked for the operator's word on an action. */
  const askedForWord = async () => {
    await handsFree();
    await overhear("Wisp, delete the Website project");
    server.confirm(confirmation());
    await write("Shall I delete the project Website in Acme?");
    await end();
    hearEverything();
    await settle();
  };

  it("takes a yes to its question also with talk in between, and keeps the actions for it", async () => {
    await askedForWord();
    await overhear(TALK);
    const talk = server.latest;
    expect(view().confirmations).toEqual([confirmation()]);
    await overhear("Yes.");
    expect(server.decided).toEqual([expect.objectContaining({ confirmationIds: [confirmation().id], agreed: true })]);
    server.end(talk, { status: "overheard" });
    await settle();
    expect(lines().slice(-1)).toEqual(["> Yes."]);
    await write("Done.");
    await end();
    expect(view().turns.at(-1)).toMatchObject({ text: "Done.", question: "Yes." });
  });

  it("goes on as after any other question once the commander takes the words as meant for it", async () => {
    await askedForWord();
    await overhear("And how is Globex doing?");
    server.step({ id: "s1", label: "Reading the agents of Globex", status: "running" });
    await settle();
    // Looking something up does not say yet who the words were for.
    expect(view()).toMatchObject({ confirmations: [confirmation()], phase: "thinking", activity: "Reading the agents of Globex" });
    const own = confirmation({ id: "c0000000-0000-4000-8000-000000000002", action: "Pause Ada in Globex?" });
    server.confirm(own);
    await settle();
    expect(view().confirmations).toEqual([own]);
    await write("Globex has one stuck agent, Ada. Shall I pause her?");
    await end();
    expect(view().confirmations).toEqual([own]);
    expect(view().turns.at(-1)).toMatchObject({ question: "And how is Globex doing?" });
    hearEverything();
    await settle();
    expect(view().phase).toBe("listening");
    await overhear("Yes.");
    expect(server.decided).toEqual([expect.objectContaining({ confirmationIds: [own.id], agreed: true })]);
  });

  it("leaves nothing of them either when it had to look something up to know", async () => {
    await askedForWord();
    await overhear("Is Ada still coming to dinner?");
    server.step({ id: "s1", label: "Looking at Ada", status: "running", looksUp: true });
    await settle();
    expect(wisp.look).toContain(lastLine());
    await end({ status: "overheard" });
    expect(lines().slice(-1)).toEqual(["< Shall I delete the project Website in Acme?"]);
    expect(view()).toMatchObject({ confirmations: [confirmation()], activity: null, working: false });
  });

  it("says a word once it looks something up for them, and does not take its own voice for the operator's", async () => {
    await inConversation();
    const before = spoken().length;
    await overhear("And how is Globex doing?");
    await wait(3_000);
    expect(spoken()).toHaveLength(before);
    server.step({ id: "s1", label: "Reading the tasks of Globex", status: "running", looksUp: true });
    await settle();
    const word = lastLine()!;
    expect(wisp.look).toContain(word);
    startTalking();
    await settle();
    expect(view().phase).toBe("speaking");
    await overhear(word);
    expect(server.asked).toHaveLength(2);
    hearEverything();
    await write("Globex has two open tasks.");
    await end();
    expect(spoken().slice(before)).toEqual([word, "Globex has two open tasks."]);
    expect(lines().slice(-2)).toEqual(["> And how is Globex doing?", "< Globex has two open tasks."]);
  });

  it("says why there is no answer, but does not listen on for more talk", async () => {
    await inConversation();
    await overhear("And how is Globex doing?");
    await end({ status: "failed", failure: failure({}) });
    expect(lastLine()).toBe(wisp.failed("It broke."));
    hearEverything();
    await settle();
    expect(view().phase).toBe("idle");
  });

  it("forgets it without a word when the server no longer knows it", async () => {
    await inConversation();
    await overhear(TALK);
    server.forget();
    await wait(600);
    expect(lines()).toEqual(["> What needs me?", "< Nothing needs you."]);
    expect(spoken()).toEqual(["Nothing needs you."]);
  });

  it("does not hear it after a typed question, unless it asked something back", async () => {
    await handsFree();
    await ask("What needs me?");
    expect(server.asked.at(-1)).toMatchObject({ named: true });
    await write("Nothing needs you.");
    await end();
    hearEverything();
    await settle();
    expect(view().phase).toBe("idle");
    await overhear(TALK);
    expect(server.asked).toHaveLength(1);

    await ask("Is anybody stuck?");
    await write("Ada is. Shall I pause her?");
    await end();
    hearEverything();
    await settle();
    expect(view().phase).toBe("listening");
  });

  it("takes what follows its “Yes?” as meant for it", async () => {
    await handsFree();
    await overhear("Hey Wisp.");
    await wait(500);
    hearEverything();
    await settle();
    expect(view().calledAt).toBeGreaterThan(START);
    await overhear("Tell me about the week");
    expect(server.asked).toEqual([expect.objectContaining({ text: "Tell me about the week", named: true })]);
  });
});

describe("the commander's answers", () => {
  it("sends what is on screen with the question, and speaks the answer while it is written", async () => {
    await ask("What needs me?");
    expect(server.asked).toEqual([expect.objectContaining({ text: "What needs me?", persona: "wisp", companyId: "company-1", path: "/ACM/command" })]);
    expect(view()).toMatchObject({ working: true, phase: "thinking" });
    await write("Two tasks need you. The first is");
    expect(lastLine()).toBe("Two tasks need you. The first is");
    expect(view().turns[1]?.live).toBe(true);
    expect(spoken()).toEqual(["Two tasks need you."]);
    await write(" the launch plan. The second");
    expect(spoken()).toEqual(["Two tasks need you.", "The first is the launch plan."]);
    await write(" is the budget.");
    await end();
    expect(spoken()).toEqual(["Two tasks need you.", "The first is the launch plan.", "The second is the budget."]);
    expect(lines()).toEqual(["> What needs me?", "< Two tasks need you. The first is the launch plan. The second is the budget."]);
    expect(view()).toMatchObject({ working: false, activity: null });
    expect(view().turns[1]?.live).toBe(false);
    expect(app.commanderChanged).toHaveBeenCalled();
  });

  it("says that a request is on its way only when nothing has appeared after a while", async () => {
    await ask();
    await wait(2_300);
    expect(spoken()).toEqual([]);
    await wait(200);
    expect(wisp.acknowledge).toContain(lastLine());
    expect(spoken()).toHaveLength(1);
    await write("The memo is ready.");
    await end();
    expect(lines()).toEqual(["> Draft the launch memo", "< The memo is ready."]);
    expect(spoken().slice(1)).toEqual(["The memo is ready."]);

    await ask("And the second memo");
    await wait(1_500);
    await write("The second memo");
    await wait(5_000);
    expect(spoken().slice(2)).toEqual([]);
    expect(lastLine()).toBe("The second memo");
  });

  it("says a word as soon as it starts to look something up, and only one", async () => {
    updateCommandPreferences({ persona: "ultron" });
    assistant.configure();
    await ask("What needs me?");
    await wait(900);
    expect(spoken()).toEqual([]);
    server.step({ id: "s1", label: "Looking at what waits for you", status: "running", looksUp: true });
    await settle();
    const word = lastLine()!;
    expect(ultron.look).toContain(word);
    expect(link.sent.filter((request) => request.type === "speak")).toEqual([expect.objectContaining({ text: word, persona: "ultron" })]);
    hearEverything();
    server.step({ id: "s1", label: "Looking at what waits for you", status: "done", looksUp: true });
    server.step({ id: "s2", label: "Reading the task ACM-1", status: "running", looksUp: true });
    await wait(5_000);
    expect(spoken()).toEqual([word]);
    expect(view()).toMatchObject({ phase: "thinking", activity: "Reading the task ACM-1" });
    await write("Two tasks need you.");
    await end();
    expect(spoken()).toEqual([word, "Two tasks need you."]);
    expect(lines()).toEqual(["> What needs me?", "< Two tasks need you."]);
  });

  it("announces only a lookup at once, and never one behind words that are being said", async () => {
    await ask("Pause Ada");
    server.step({ id: "s1", label: "Pausing Ada", status: "running" });
    await wait(2_000);
    expect(spoken()).toEqual([]);
    await wait(500);
    expect(wisp.acknowledge).toContain(lastLine());
    // The word was said already.
    server.step({ id: "s2", label: "Looking at Ada", status: "running", looksUp: true });
    await write("Ada is paused.");
    await end();
    expect(spoken().slice(1)).toEqual(["Ada is paused."]);

    await ask("How is Acme doing?");
    const first = server.latest;
    await ask("And how is Globex doing?");
    const before = spoken().length;
    server.write("Acme is fine. Nobody is", first);
    await settle();
    server.step({ id: "s3", label: "Reading the spending of Globex", status: "running", looksUp: true });
    await settle();
    expect(spoken().slice(before)).toEqual(["Acme is fine."]);
    // An answer that has begun needs no word either.
    hearEverything();
    server.step({ id: "s4", label: "Reading the spending of Acme", status: "running", looksUp: true }, first);
    await settle();
    expect(spoken().slice(before)).toEqual(["Acme is fine."]);
  });

  it("shows what it is doing while it works", async () => {
    await ask("How is Acme doing?");
    server.step({ id: "s1", label: "Reading the tasks of Acme", status: "running" });
    await settle();
    expect(view()).toMatchObject({ activity: "Reading the tasks of Acme", working: true });
    server.step({ id: "s1", label: "Reading the tasks of Acme", status: "done" });
    await settle();
    expect(view().activity).toBeNull();
  });

  it("does not speak a sentence twice when the connection breaks and comes back", async () => {
    await ask();
    await write("One is done. Two is");
    expect(spoken()).toEqual(["One is done."]);
    server.cut();
    server.write(" done. Three is done.");
    await wait(600);
    expect(server.follows).toHaveLength(2);
    expect(spoken()).toEqual(["One is done.", "Two is done."]);
    await end();
    expect(spoken()).toEqual(["One is done.", "Two is done.", "Three is done."]);
    expect(lines()).toEqual(["> Draft the launch memo", "< One is done. Two is done. Three is done."]);
  });

  it("says once that WispOS does not answer, and carries on when it is back", async () => {
    await ask();
    hearEverything();
    server.down = true;
    server.cut();
    await wait(1_600);
    expect(spoken().filter((line) => line === wisp.unreachable)).toHaveLength(1);
    await wait(20_000);
    expect(spoken().filter((line) => line === wisp.unreachable)).toHaveLength(1);
    server.down = false;
    server.write("The memo is ready.");
    await wait(5_000);
    await end();
    expect(lastLine()).toBe("The memo is ready.");
  });

  it("says so when the server no longer knows the answer", async () => {
    await ask();
    await write("The memo");
    server.forget();
    await wait(600);
    expect(lines()).toEqual(["> Draft the launch memo", "< The memo", `< ${wisp.lost}`]);
    expect(spoken()).toEqual([wisp.lost]);
    expect(view().working).toBe(false);
  });

  it("reads only the beginning of a long answer", async () => {
    await ask();
    server.write("One is done. Two is done. Three is done. Four is done. Five is done. Six is done. Seven is done.");
    await end();
    expect(spoken()).toEqual(["One is done.", "Two is done.", "Three is done.", "Four is done.", wisp.restOnScreen]);
  });

  it("waits with an answer until the operator has finished speaking", async () => {
    await ask();
    view().startListening();
    server.write("The memo is ready.");
    await end();
    expect(lastLine()).toBe("The memo is ready.");
    expect(spoken()).toEqual([]);
    view().stopListening();
    await wait(200);
    engine({ type: "final", text: "What time is it?", sttMs: 90 });
    await settle();
    expect([...spoken()].sort()).toEqual(["It's 2:05 pm.", "The memo is ready."]);
  });

  it("shows a late answer to an abandoned request without speaking it", async () => {
    await ask();
    view().silence();
    await settle();
    expect(view().phase).toBe("idle");
    expect(view().working).toBe(true);
    view().submit("What time is it?");
    server.write("The memo is ready.");
    await end();
    expect(lines()).toContain("< The memo is ready.");
    expect(spoken()).toEqual(["It's 2:05 pm."]);
  });

  it("names the question an answer belongs to, also when a later one was asked meanwhile", async () => {
    await ask("Draft the launch memo");
    const first = server.latest;
    await ask("How is Acme doing?");
    server.end(first, { status: "failed", failure: failure({ message: "WispOS stopped before this answer was complete." }) });
    await settle();
    expect(view().turns.at(-1)).toMatchObject({ text: wisp.failed("WispOS stopped before this answer was complete."), question: "Draft the launch memo" });
    await write("Acme is fine.");
    await end();
    expect(view().turns.at(-1)).toMatchObject({ text: "Acme is fine.", question: "How is Acme doing?" });
  });

  it("names no question for what nobody asked", async () => {
    updateCommandPreferences({ speakReplies: false });
    assistant.configure();
    await ask("What time is it?");
    view().submit("Hey Wisp");
    await settle();
    expect(view().turns.at(-1)).toMatchObject({ text: expect.toBeOneOf([...wisp.attention]), question: "" });
    microphone.problem = new MicrophoneError("missing", null);
    view().startListening();
    await settle();
    expect(view().turns.at(-1)).toMatchObject({ text: MICROPHONE_COPY.missing, question: "" });
  });

  it("names the question also when the next one came while a name was looked up", async () => {
    let found!: (named: { name: string; path: string } | null) => void;
    setApp({ findNamed: () => new Promise((resolve) => { found = resolve; }) });
    await ask("Open Ada");
    await ask("How is Acme doing?");
    found({ name: "Ada", path: "/agents/ada" });
    await settle();
    expect(view().turns.at(-1)).toMatchObject({ text: wisp.opening("Ada"), question: "Open Ada" });

    await ask("Open Bea");
    await ask("How is Globex doing?");
    found(null);
    await settle();
    // Nothing here goes by that name, so the commander gets the words.
    expect(server.asked.map(({ text }) => text)).toEqual(["How is Acme doing?", "How is Globex doing?", "Open Bea"]);
    await write("There is no Bea.");
    await end();
    expect(view().turns.at(-1)).toMatchObject({ text: "There is no Bea.", question: "Open Bea" });
  });

  it("opens the page the commander shows, only while the operator waits for it", async () => {
    await ask("Show me the blocked tasks of Acme");
    server.show("/ACM/issues?status=blocked");
    await settle();
    expect(app.open).toHaveBeenCalledWith("/ACM/issues?status=blocked");
    view().silence();
    server.show("/ACM/agents/all");
    await settle();
    expect(app.open).toHaveBeenCalledTimes(1);
  });

  it("goes on answering and speaking when the organization changes", async () => {
    await ask();
    await write("The memo is ready. ");
    setApp({ company: { id: "company-2", name: "Globex" } });
    await write("It has two pages.");
    await end();
    expect(spoken()).toEqual(["The memo is ready.", "It has two pages."]);
    expect(lastLine()).toBe("The memo is ready. It has two pages.");
    await ask("And for Globex?");
    expect(server.asked[1]?.companyId).toBe("company-2");
  });

  it("forgets everything when somebody else signs in, and stops nothing", async () => {
    await ask();
    setApp({ accountId: "user-2" });
    await settle();
    expect(view()).toMatchObject({ turns: [], working: false });
    await end();
    expect(view().turns).toEqual([]);
    expect(server.stopped).toEqual([]);
  });
});

describe("what goes wrong", () => {
  it("offers its page when the program is signed out or missing", async () => {
    await ask();
    await end({ status: "failed", failure: failure({ code: "signed_out", message: "Claude is signed out." }) });
    expect(lastLine()).toBe(wisp.signedOut("Claude"));
    view().submit("Yes");
    await settle();
    expect(app.open).toHaveBeenCalledWith("/commander");

    await ask("Try again");
    await end({ status: "failed", failure: failure({ code: "not_installed", engine: "codex" }) });
    expect(lastLine()).toBe(wisp.notInstalled("Codex"));
  });

  it("says until when the limit holds, and goes on with the other program on a yes", async () => {
    server.current = { ...server.current, engines: server.current.engines.map((option) => ({ ...option, installed: true })) };
    await createAssistant();
    await ask("What needs me?");
    await end({ status: "failed", failure: failure({ code: "limit_reached", retryAt: new Date(START + 2 * 3_600_000).toISOString() }) });
    expect(lastLine()).toBe(wisp.limitReached("Claude", "4:05 pm", "Codex"));
    hearEverything();
    await settle();
    // Asked, so the answer needs no name.
    await handsFree();
    await overhear("Yes, please");
    expect(server.changed).toEqual([{ engine: "codex" }]);
    expect(server.asked.map(({ text }) => text)).toEqual(["What needs me?", "What needs me?"]);
    expect(new Set(server.asked.map(({ id }) => id)).size).toBe(2);
    await write("Nothing needs you.");
    await end();
    expect(view().turns.at(-1)).toMatchObject({ text: "Nothing needs you.", question: "What needs me?" });
  });

  it("only says until when the limit holds when there is no other program", async () => {
    await ask("What needs me?");
    await end({ status: "failed", failure: failure({ code: "limit_reached", retryAt: new Date(START + 86_400_000).toISOString() }) });
    expect(lastLine()).toBe(wisp.limitReached("Claude", "tomorrow at 2:05 pm", null));
    view().submit("Yes");
    await settle();
    expect(server.changed).toEqual([]);
  });

  it("gives the reason of an interrupted or failed answer, and keeps what was written", async () => {
    await ask();
    await write("The memo is");
    await end({ status: "failed", failure: failure({ code: "interrupted", message: "the server stopped before the answer was complete" }) });
    expect(lines()).toEqual(["> Draft the launch memo", "< The memo is", "< I'm afraid that didn't work. The server stopped before the answer was complete."]);
  });

  it("gives the server's reason when it refuses a question", async () => {
    server.refuse = new ApiError("Five questions wait already.", 429, { error: "Five questions wait already." });
    await ask();
    expect(lastLine()).toBe(wisp.failed("Five questions wait already."));
    expect(view().working).toBe(false);
  });

  it("only works on the computer WispOS runs on, and local commands still do", async () => {
    server.current = { ...server.current, unavailable: "not_local" };
    const prepared = server.prepared.length;
    await createAssistant();
    expect(server.prepared).toHaveLength(prepared);
    await ask();
    expect(lastLine()).toBe(wisp.notLocal);
    expect(server.asked).toEqual([]);
    view().submit("Open the tasks");
    await settle();
    expect(app.open).toHaveBeenCalledWith("/issues");
  });
});

describe("actions that wait for the operator's word", () => {
  const raise = async (over: Partial<CommanderConfirmation> = {}, text = "Shall I delete the project Website in Acme?") => {
    await ask("Delete the Website project");
    server.confirm(confirmation(over));
    await write(text);
    await end();
  };

  it("shows them without saying more than the commander asked, and agrees by voice to what it asked", async () => {
    await raise();
    server.confirm(confirmation({ id: "c0000000-0000-4000-8000-000000000002", action: "Archive the goal Launch in Acme?" }), server.latest);
    expect(view().confirmations).toEqual([confirmation()]);
    expect(spoken()).toEqual(["Shall I delete the project Website in Acme?"]);
    hearEverything();
    await settle();
    await handsFree();
    await overhear("Yes, go ahead");
    expect(server.decided).toEqual([expect.objectContaining({ confirmationIds: [confirmation().id], agreed: true, companyId: "company-1" })]);
    expect(view().confirmations).toEqual([]);
    await write("Done: the project Website is deleted.");
    await end();
    expect(lastLine()).toBe("Done: the project Website is deleted.");
    expect(spoken()).toContain("Done: the project Website is deleted.");
  });

  it("agrees by voice also after only its name", async () => {
    await raise();
    hearEverything();
    await settle();
    await handsFree();
    await overhear("Hey Wisp.");
    await overhear("Yes.");
    expect(server.decided).toEqual([expect.objectContaining({ confirmationIds: [confirmation().id], agreed: true })]);
    await write("Done.");
    await end();
    expect(view().turns.at(-1)).toMatchObject({ text: "Done.", question: "Yes." });
  });

  it("reads the action out when the answer did not ask it", async () => {
    await raise({}, "I can do that.");
    expect(spoken()).toEqual(["I can do that.", "Delete the project Website in Acme?"]);
  });

  it("takes the answer from the buttons", async () => {
    await raise();
    view().decide(true);
    await settle();
    expect(lines().slice(-1)).toEqual(["> Yes, do it."]);
    expect(server.decided[0]).toMatchObject({ agreed: true });
    expect(view()).toMatchObject({ confirmations: [], working: true });
  });

  it("says the persona's short line when they are refused", async () => {
    await raise();
    view().submit("No");
    await settle();
    expect(server.decided[0]).toMatchObject({ agreed: false });
    expect(lastLine()).toBe(wisp.refused);
    expect(view()).toMatchObject({ confirmations: [], working: false });
  });

  it("takes “cancel” and “never mind” for a no, also without the name", async () => {
    await raise();
    hearEverything();
    await settle();
    await handsFree();
    await overhear("Never mind.");
    expect(server.decided).toEqual([expect.objectContaining({ confirmationIds: [confirmation().id], agreed: false })]);
    expect(lines().slice(-2)).toEqual(["> Never mind.", `< ${wisp.refused}`]);
    expect(view().confirmations).toEqual([]);

    await raise({ id: "c0000000-0000-4000-8000-000000000003" });
    view().submit("Cancel that");
    await settle();
    expect(server.decided).toHaveLength(2);
    expect(server.stopped).toEqual([]);
  });

  it("keeps them while only the voice is stopped", async () => {
    await raise();
    startTalking();
    await settle();
    view().submit("Stop");
    await settle();
    expect(server.decided).toEqual([]);
    expect(view().confirmations).toEqual([confirmation()]);
  });

  it("lets them go when something else is asked", async () => {
    await raise();
    await ask("What needs me?");
    expect(server.decided).toEqual([]);
    expect(view().confirmations).toEqual([]);
    expect(server.asked.map(({ text }) => text)).toEqual(["Delete the Website project", "What needs me?"]);
  });

  const archive = confirmation({ id: "c0000000-0000-4000-8000-000000000002", action: "Archive the goal Launch in Acme?", dangerous: false });
  /** Two questions at once; the first raises an action, the second ends with `second`. */
  const twoAnswers = async (second: string) => {
    await ask("Delete the Website project");
    const first = server.latest;
    await ask("How much did Acme spend?");
    const other = server.latest;
    server.confirm(confirmation(), first);
    server.write("Shall I delete the project Website in Acme?", first);
    server.end(first);
    await settle();
    server.write(second, other);
    server.end(other);
    await settle();
    expect(view().confirmations).toEqual([confirmation()]);
  };

  it("hands a yes to the commander when its last question was about something else, and carries nothing out", async () => {
    await twoAnswers("Acme spent 40 dollars. Do you want the breakdown by agent?");
    hearEverything();
    await settle();
    await handsFree();
    await overhear("Yes");
    expect(server.decided).toEqual([]);
    expect(server.asked.map(({ text }) => text)).toEqual(["Delete the Website project", "How much did Acme spend?", "Yes"]);
    expect(view().confirmations).toEqual([]);
  });

  it("agrees to the actions with a yes when the next answer only told something", async () => {
    await twoAnswers("Acme spent 40 dollars.");
    view().submit("Yes");
    await settle();
    expect(server.decided).toEqual([expect.objectContaining({ confirmationIds: [confirmation().id], agreed: true })]);
    expect(server.asked).toHaveLength(2);
  });

  it("takes a yes for the page it offered itself, not for the actions that wait", async () => {
    await raise();
    setApp({ company: null });
    view().submit("Open the tasks");
    await settle();
    expect(lastLine()).toBe(wisp.noCompany);
    view().submit("Yes");
    await settle();
    expect(app.openSetup).toHaveBeenCalledTimes(1);
    expect(server.decided).toEqual([]);
    expect(view().confirmations).toEqual([confirmation()]);
  });

  it("agrees by voice only to what was asked last, while the buttons decide everything they stand next to", async () => {
    await ask("Delete the Website project");
    const first = server.latest;
    await ask("Archive the Launch goal");
    const second = server.latest;
    server.confirm(confirmation(), first);
    server.write("Shall I delete the project Website in Acme?", first);
    server.end(first);
    await settle();
    server.confirm(archive, second);
    server.write("Shall I archive the goal Launch in Acme?", second);
    server.end(second);
    await settle();
    expect(view().confirmations).toEqual([confirmation(), archive]);

    view().submit("Yes");
    await settle();
    expect(server.decided).toEqual([expect.objectContaining({ confirmationIds: [archive.id], agreed: true })]);
    expect(view().confirmations).toEqual([confirmation()]);
    await end();

    view().decide(false);
    await settle();
    expect(server.decided[1]).toMatchObject({ confirmationIds: [confirmation().id], agreed: false });
    expect(view().confirmations).toEqual([]);
  });

  it("asks the commander what a yes means after the interface was switched away and back", async () => {
    await raise();
    assistant.stop();
    assistant.start(null);
    await settle();
    expect(view().confirmations).toEqual([confirmation()]);
    view().submit("Yes");
    await settle();
    expect(server.decided).toEqual([]);
    expect(server.asked.map(({ text }) => text)).toEqual(["Delete the Website project", "Yes"]);
  });

  it("sends the decision again under the same id after a broken connection", async () => {
    await raise();
    const ids: string[] = [];
    const decide = server.decide;
    server.decide = vi.fn((input) => {
      ids.push(input.id);
      return decide(input);
    });
    server.down = true;
    view().decide(true);
    await wait(3_000);
    expect(server.decided).toEqual([]);
    server.down = false;
    await wait(5_000);
    expect(server.decided).toEqual([expect.objectContaining({ confirmationIds: [confirmation().id], agreed: true })]);
    expect(ids.length).toBeGreaterThan(1);
    expect(new Set(ids).size).toBe(1);
    await write("Done: the project Website is deleted.");
    await end();
    expect(lastLine()).toBe("Done: the project Website is deleted.");
  });

  it("brings back what still waits when the server refuses the decision, and does not say that nothing was done", async () => {
    await raise();
    server.current = { ...server.current, confirmations: [confirmation()] };
    server.refuseDecision = new ApiError("The decision could not be recorded.", 500, { error: "The decision could not be recorded." });
    view().decide(true);
    await settle();
    expect(lastLine()).toBe(wisp.notDecided("The decision could not be recorded.", true));
    expect(view()).toMatchObject({ confirmations: [confirmation()], working: false });

    server.refuseDecision = null;
    view().submit("Yes");
    await settle();
    expect(server.decided).toEqual([expect.objectContaining({ confirmationIds: [confirmation().id], agreed: true })]);
  });

  it("says only that the decision was not taken when nothing waits any more", async () => {
    await raise();
    server.refuseDecision = new ApiError("These actions no longer wait for an answer.", 409, { error: "These actions no longer wait for an answer." });
    view().submit("No");
    await settle();
    expect(lines().slice(-2)).toEqual([`< ${wisp.refused}`, `< ${wisp.notDecided("These actions no longer wait for an answer.", false)}`]);
    expect(view().confirmations).toEqual([]);
  });
});

describe("its life in the window", () => {
  it("makes the commander ready for the persona when the command view opens, and again when it changes", async () => {
    expect(server.prepared).toEqual([{ persona: "wisp" }]);
    updateCommandPreferences({ persona: "ultron" });
    assistant.configure();
    await settle();
    expect(server.prepared).toEqual([{ persona: "wisp" }, { persona: "ultron" }]);
    updateCommandPreferences({ interfaceMode: "classic" });
    assistant.stop();
    assistant.start(null);
    await settle();
    expect(server.prepared).toHaveLength(2);
  });

  it("closes the microphone at once but finishes its last line", async () => {
    await handsFree();
    // The switch unmounts the provider at once, so the line has to be on its way before.
    const send = link.send.bind(link);
    const modes: string[] = [];
    link.send = (request) => {
      if (request.type === "speak") modes.push(getCommandPreferences().interfaceMode);
      return send(request);
    };
    view().submit("classic view");
    await settle();
    expect(modes).toEqual(["command"]);
    expect(getCommandPreferences().interfaceMode).toBe("classic");
    assistant.stop();
    expect(microphone.isOpen).toBe(false);
    await wait(2_000);
    expect(link.stop).not.toHaveBeenCalled();
    hearEverything();
    await wait(2_000);
    expect(link.stop).toHaveBeenCalledTimes(1);
    expect(spoken()).toEqual([wisp.classicView]);
  });

  it("shows an answer that came while it was away, without reading it out", async () => {
    await ask();
    assistant.stop();
    server.write("The memo is ready.");
    await end();
    expect(lastLine()).not.toBe("The memo is ready.");
    assistant.start(null);
    await settle();
    expect(lines()).toEqual(["> Draft the launch memo", "< The memo is ready."]);
    expect(spoken()).toEqual([]);
    expect(view().phase).toBe("idle");
  });

  it("follows what is still open after a reload, and shows it without speaking", async () => {
    server.add("e0000000-0000-4000-8000-000000000001", "Draft the launch memo");
    server.write("The memo is");
    server.current = { ...server.current, open: ["e0000000-0000-4000-8000-000000000001"] };
    await createAssistant();
    expect(lines()).toEqual(["> Draft the launch memo", "< The memo is"]);
    expect(view()).toMatchObject({ working: true, phase: "idle" });
    await write(" ready. It has two pages.");
    await end();
    expect(lines()).toEqual(["> Draft the launch memo", "< The memo is ready. It has two pages."]);
    expect(spoken()).toEqual([]);
  });

  it("shows the actions that still wait after a reload, and takes the word of their buttons", async () => {
    server.current = { ...server.current, confirmations: [confirmation()] };
    await createAssistant();
    expect(view().confirmations).toEqual([confirmation()]);
    expect(spoken()).toEqual([]);
    view().decide(false);
    await settle();
    expect(server.decided[0]).toMatchObject({ confirmationIds: [confirmation().id], agreed: false });
  });

  it("asks the commander what a yes means after a reload, since nobody knows what was asked last", async () => {
    server.current = { ...server.current, confirmations: [confirmation()] };
    await createAssistant();
    view().submit("Yes");
    await settle();
    expect(server.decided).toEqual([]);
    expect(server.asked.map(({ text }) => text)).toEqual(["Yes"]);
  });

  it("does not take up an answer again after the next question cut it short", async () => {
    await ask();
    const first = server.latest;
    await write("The memo is ready. It covers the launch. ");
    startTalking();
    view().submit("What time is it?");
    await settle();
    const before = spoken().length;
    server.write("I also booked the room.", first);
    server.end(first);
    await wait(2_500);
    expect(spoken()).toHaveLength(before);
    expect(lines()).toContain("< The memo is ready. It covers the launch. I also booked the room.");
  });

  it("keeps the engine and the conversation when the interface is switched back quickly", async () => {
    await ask();
    await write("The memo is ready.");
    await end();
    assistant.stop();
    assistant.start(null);
    await wait(5_000);
    expect(link.stop).not.toHaveBeenCalled();
    expect(lines()).toEqual(["> Draft the launch memo", "< The memo is ready."]);
  });
});
