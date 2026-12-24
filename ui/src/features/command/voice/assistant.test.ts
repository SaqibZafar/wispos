import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IssueComment } from "@paperclipai/shared";
import type { TranscriptEntry } from "@/adapters";
import type { RunForIssue } from "@/api/activity";
import { ApiError } from "@/api/client";
import type { LiveRunForIssue } from "@/api/heartbeats";
import type { EngineEvent, EngineRequest } from "../contract";
import { DEFAULT_COMMAND_PREFERENCES, getCommandPreferences, updateCommandPreferences } from "../preferences";
import { Assistant } from "./assistant";
import { MicrophoneError, type MicrophoneEvents } from "./audio/microphone";
import type { SpeakerEvents } from "./audio/speaker";
import type { ChatGateway } from "./brain/agent-chat";
import type { AssistantApp } from "./brain/local-commands";
import { ENGINE_COPY, MICROPHONE_COPY, PERSONA_COPY } from "./copy";
import { NO_ENGINE, type EngineLinkEvents } from "./engine-link";
import { FOLLOW_UP_MS } from "./logic/listening";

const jarvis = PERSONA_COPY.jarvis;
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

/** The agent's chat as the server keeps it. */
class FakeChat implements ChatGateway {
  live: LiveRunForIssue[] = [];
  runs: RunForIssue[] = [];
  comments: IssueComment[] = [];
  sent: string[] = [];
  refuse: unknown = null;
  /** The message is held up on its way for as long as this takes. */
  delay: Promise<void> | null = null;
  send: ChatGateway["send"] = async (_target, body, _requestId, onChat) => {
    if (this.refuse) throw this.refuse;
    onChat("chat-1");
    await this.delay;
    return { chatId: "chat-1", comment: { id: `ask-${this.sent.push(body)}`, createdAt: new Date() } };
  };
  liveRuns = async () => this.live;
  recentRuns = async () => this.runs;
  commentsAfter = async () => this.comments;
  hasOpenQuestion = async () => false;
  takeBack = async () => false;
  cancelRun = async () => null;

  begin(id: string, comment = `ask-${this.sent.length}`) {
    const run = { id, agentId: "agent-1", status: "running", createdAt: new Date().toISOString(), contextCommentId: comment };
    this.live = [run as LiveRunForIssue];
    this.runs = [{ ...run, runId: id, wakeCommentIds: [comment] } as unknown as RunForIssue, ...this.runs];
  }
  end(id: string, reply: string | null, status = "succeeded") {
    this.live = [];
    this.runs = this.runs.map((run) => run.runId === id ? { ...run, status } : run);
    if (reply !== null) this.comments = [...this.comments, { id: `reply-${id}`, body: reply, authorAgentId: "agent-1", createdByRunId: id, createdAt: new Date() } as IssueComment];
  }
}

let link: FakeLink;
let speaker: FakeSpeaker;
let microphone: FakeMicrophone;
let chat: FakeChat;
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

beforeEach(async () => {
  vi.useFakeTimers({ now: START });
  updateCommandPreferences(DEFAULT_COMMAND_PREFERENCES);
  chat = new FakeChat();
  heard = 0;
  assistant = new Assistant({
    link: (events) => link = new FakeLink(events),
    speaker: (events) => speaker = new FakeSpeaker(events),
    microphone: (events) => microphone = new FakeMicrophone(events),
    chat,
  });
  app = {
    accountId: "user-1", company: { id: "company-1", name: "Acme" }, agent: { id: "agent-1", name: "Friday", paused: false },
    hasAgents: true, loading: false, problem: null, liveEvents: false, microphoneInUse: false,
    readStatus: vi.fn(async () => ({
      running: 2, idle: 1, paused: 0, failing: 0, openTasks: 5, blockedTasks: 1, spentCents: 1_250, budgetCents: 0, approvals: 0,
    })),
    readWaiting: vi.fn(async () => ({ titles: ["Approve the launch plan"], total: 1 })),
    open: vi.fn(), back: vi.fn(), openSetup: vi.fn(), messageSent: vi.fn(),
  };
  assistant.setApp(app);
  assistant.start(null);
  link.connected = true;
  link.events.onState({ ...NO_ENGINE, availability: "ready", sttDevice: "GPU" });
  await settle();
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
    view().submit("Status report");
    await settle();
    expect(lines()).toEqual(["> Status report", "< 2 agents are running. 5 tasks are open, 1 of them blocked. Spending this month is $12.50."]);
    expect(spoken()).toEqual(["2 agents are running.", "5 tasks are open, 1 of them blocked.", "Spending this month is $12.50."]);
    expect(chat.sent).toEqual([]);
    expect(view().phase).toBe("thinking");
    startTalking();
    await settle();
    expect(view()).toMatchObject({ phase: "speaking", stats: { sttDevice: "GPU" } });
    hearEverything();
    await settle();
    expect(view().phase).toBe("idle");
  });

  it("says so when the figures cannot be read", async () => {
    setApp({ readStatus: async () => { throw new ApiError("Boom", 403, { error: "You may not see this" }); } });
    view().submit("status");
    await settle();
    expect(lastLine()).toBe("I couldn't read that just now, sir. You may not see this.");
  });

  it("takes only a leading name off a typed request", async () => {
    view().submit("Jarvis, rename the agent Jarvis");
    view().submit("Hello Jarvis");
    await settle();
    expect(chat.sent).toEqual(["Rename the agent Jarvis"]);
    expect(lines()).toContain("> Hello Jarvis");
    expect(lastLine()).toBe(jarvis.greeting("afternoon"));
  });

  it("changes persona and answers with the new voice", async () => {
    view().submit("switch to ultron");
    await settle();
    expect(getCommandPreferences().persona).toBe("ultron");
    expect(lastLine()).toBe(PERSONA_COPY.ultron.online);
    expect(link.sent.filter((request) => request.type === "speak").every((request) => request.persona === "ultron")).toBe(true);
  });

  it("claims to listen only once the microphone is open", async () => {
    view().submit("turn on hands-free");
    await settle();
    expect(lastLine()).toBe(jarvis.handsFree(true));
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
    expect(lastLine()).toBe("It's 2:05 pm, sir.");
    expect(view().phase).toBe("idle");
    view().submit("speak louder");
    await settle();
    expect(lastLine()).toBe(ENGINE_COPY.unsupported);
    view().startListening();
    view().startListening();
    await settle();
    expect(lines().filter((line) => line === `< ${ENGINE_COPY.unsupported}`)).toHaveLength(1);
  });
});

describe("what is missing", () => {
  it("names a missing company and opens the setup on a yes", async () => {
    setApp({ company: null, agent: null, hasAgents: false });
    view().submit("Write a press release");
    await settle();
    expect(lastLine()).toBe(jarvis.noCompany);
    expect(view().agentName).toBeNull();
    view().submit("yes please");
    await settle();
    expect(app.openSetup).toHaveBeenCalledTimes(1);
    expect(lastLine()).toBe(jarvis.openingSetup);
  });

  it("points at the agents when none is the primary one, and takes a no", async () => {
    setApp({ agent: null });
    view().submit("Write a press release");
    await settle();
    expect(lastLine()).toBe(jarvis.noPrimary("Acme"));
    view().submit("no");
    await settle();
    expect(lastLine()).toBe(jarvis.declined);
    expect(app.open).not.toHaveBeenCalled();
    expect(chat.sent).toEqual([]);
  });

  it("claims nothing while the app is loading or its agents cannot be read", async () => {
    setApp({ company: null, agent: null, loading: true });
    view().submit("Write a press release");
    await settle();
    expect(lastLine()).toBe(jarvis.notReady);
    setApp({ loading: false, problem: "The server is away." });
    view().submit("Write a press release");
    await settle();
    expect(lastLine()).toBe(jarvis.unread("The server is away."));
  });
});

describe("listening", () => {
  it("takes a command while the button is held", async () => {
    view().startListening();
    await settle();
    expect(view()).toMatchObject({ phase: "listening", micOn: true });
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
    expect(lines()).toEqual(["> What time is it?", "< It's 2:05 pm, sir."]);
    expect(view()).toMatchObject({ partial: "", stats: { sttMs: 120 } });
  });

  it("answers to its name, then for a while without it", async () => {
    await handsFree();
    await overhear("What time is it?");
    expect(view().turns).toEqual([]);
    await overhear("Jarvis, what time is it?");
    expect(lines()).toEqual(["> What time is it?", "< It's 2:05 pm, sir."]);
    hearEverything();
    await settle();
    expect(view().phase).toBe("listening");

    await wait(FOLLOW_UP_MS / 2);
    await overhear("And what day is it?");
    expect(lastLine()).toBe("It's Thursday 24 December, sir.");
    hearEverything();
    await wait(FOLLOW_UP_MS + 100);
    expect(view().phase).toBe("idle");
    await overhear("What day is it?");
    expect(view().turns).toHaveLength(4);
  });

  it("lets go of the open conversation when the button says stop", async () => {
    await handsFree();
    await overhear("Jarvis");
    expect(spoken()).toEqual([jarvis.attention[0]]);
    hearEverything();
    await settle();
    expect(view().phase).toBe("listening");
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
    expect(spoken()).toEqual([jarvis.notHeard]);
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

describe("the agent's answers", () => {
  const ask = async (text = "Draft the launch memo") => {
    view().submit(text);
    await settle();
  };
  const write = async (runId: string, text: string, over: Partial<Extract<TranscriptEntry, { kind: "assistant" }>> = {}) => {
    assistant.receiveTranscript(runId, [{ kind: "assistant", ts: new Date().toISOString(), text, delta: true, ...over }]);
    await settle();
  };

  it("acknowledges a slow answer, then reads it out once", async () => {
    await ask();
    expect(chat.sent).toEqual(["Draft the launch memo"]);
    expect(app.messageSent).toHaveBeenCalledWith(expect.objectContaining({ companyId: "company-1", agentId: "agent-1" }), "chat-1");
    expect(view().turns).toHaveLength(1);
    await wait(1_300);
    expect(jarvis.acknowledge).toContain(lastLine());
    expect(view()).toMatchObject({ phase: "thinking" });
    expect(view().turns[1]).toMatchObject({ role: "assistant", live: true });
    expect(spoken()).toHaveLength(1);

    chat.begin("run-1");
    await wait(2_500);
    expect(assistant.followedRuns.get().map(({ run }) => run.id)).toEqual(["run-1"]);
    chat.end("run-1", "The memo is ready. It has **two** pages.");
    await wait(2_500);
    expect(lines()).toEqual(["> Draft the launch memo", "< The memo is ready. It has **two** pages."]);
    expect(view().turns[1]?.live).toBe(false);
    expect(spoken().slice(1)).toEqual(["The memo is ready.", "It has two pages."]);
    await wait(10_000);
    expect(spoken()).toHaveLength(3);
    expect(assistant.followedRuns.get()).toEqual([]);
  });

  it("speaks an answer while it is written and does not repeat it at the end", async () => {
    await ask();
    chat.begin("run-1");
    await wait(2_500);
    const before = spoken().length;
    await write("run-1", "The memo is ready. It covers", { channel: "final" });
    expect(lastLine()).toBe("The memo is ready. It covers");
    expect(spoken().slice(before)).toEqual(["The memo is ready."]);
    await write("run-1", "The memo is ready. It covers the launch. I also", { channel: "final" });
    expect(spoken().slice(before)).toEqual(["The memo is ready.", "It covers the launch."]);
    chat.end("run-1", "The memo is ready. It covers the launch. I also booked the room.");
    await wait(2_500);
    expect(spoken().slice(before)).toEqual(["The memo is ready.", "It covers the launch.", "I also booked the room."]);
    expect(view().turns).toHaveLength(2);
  });

  it("shows a late answer to an abandoned request without speaking it", async () => {
    await ask();
    chat.begin("run-1");
    await wait(2_500);
    view().silence();
    await settle();
    expect(view().phase).toBe("idle");
    expect(view().turns.some((turn) => turn.live)).toBe(false);
    expect(assistant.followedRuns.get()).toEqual([]);
    const before = spoken().length;
    view().submit("What time is it?");
    chat.end("run-1", "The memo is ready.");
    await wait(4_000);
    expect(lastLine()).toBe("The memo is ready.");
    expect(spoken().slice(before)).toEqual(["It's 2:05 pm, sir."]);
  });

  it("does not take up an answer again after it was cut short", async () => {
    await ask();
    chat.begin("run-1");
    await wait(2_500);
    hearEverything();
    await write("run-1", "The memo is ready. It covers the launch. ", { channel: "final" });
    startTalking();
    view().submit("What time is it?");
    await settle();
    const before = spoken().length;
    await write("run-1", "The memo is ready. It covers the launch. I also booked the room. ", { channel: "final" });
    chat.end("run-1", "The memo is ready. It covers the launch. I also booked the room.");
    await wait(2_500);
    expect(spoken()).toHaveLength(before);
    expect(lastLine()).toBe("The memo is ready. It covers the launch. I also booked the room.");
  });

  it("gives one answer once when it covers a second request as well", async () => {
    await ask();
    chat.begin("run-1");
    await wait(2_500);
    await ask("And make it short");
    await wait(1_500);
    expect(view().turns.filter((turn) => turn.live)).toHaveLength(2);
    const before = spoken().length;
    chat.end("run-1", "The memo is ready, and short.");
    await wait(12_000);
    hearEverything();
    await settle();
    expect(lines()).toEqual(["> Draft the launch memo", "> And make it short", "< The memo is ready, and short."]);
    expect(spoken().slice(before)).toEqual(["The memo is ready, and short."]);
    expect(view().phase).toBe("idle");
  });

  it("waits with an answer until the operator has finished speaking", async () => {
    await ask();
    chat.begin("run-1");
    await wait(2_500);
    const before = spoken().length;
    view().startListening();
    chat.end("run-1", "The memo is ready.");
    await wait(2_500);
    expect(lastLine()).toBe("The memo is ready.");
    expect(spoken()).toHaveLength(before);
    view().stopListening();
    await wait(200);
    engine({ type: "final", text: "What time is it?", sttMs: 90 });
    await settle();
    expect(spoken().slice(before).sort()).toEqual(["It's 2:05 pm, sir.", "The memo is ready."]);
  });

  it("reads only the beginning of a long answer", async () => {
    await ask();
    chat.begin("run-1");
    await wait(2_500);
    const before = spoken().length;
    chat.end("run-1", "One is done. Two is done. Three is done. Four is done. Five is done. Six is done. Seven is done.");
    await wait(2_500);
    expect(spoken().slice(before)).toEqual(["One is done.", "Two is done.", "Three is done.", "Four is done.", jarvis.restOnScreen]);
  });

  it("explains a paused agent, a failed run and a refused message", async () => {
    setApp({ agent: { id: "agent-1", name: "Friday", paused: true } });
    await ask();
    expect(lastLine()).toBe(jarvis.paused("Friday"));
    expect(view().phase).not.toBe("idle");
    hearEverything();
    await settle();
    expect(view().phase).toBe("idle");

    setApp({ agent: { id: "agent-1", name: "Friday", paused: false } });
    await ask("Try again");
    chat.begin("run-2");
    await wait(2_500);
    chat.end("run-2", null, "timed_out");
    await wait(8_000);
    expect(lastLine()).toBe("I'm afraid Friday ran into a problem, sir. The run took too long.");

    chat.refuse = new ApiError("No", 403, { error: "You may not write here" });
    await ask("And again");
    expect(lastLine()).toBe("I couldn't reach Friday, sir. You may not write here.");
  });

  it("says so when the agent cannot start until its setup is repaired", async () => {
    setApp({ agent: { id: "agent-1", name: "Friday", paused: false } });
    await ask();
    chat.begin("run-1");
    chat.live = chat.live.map((run) => ({ ...run, status: "queued" }));
    await wait(14_000);
    expect(lastLine()).toBe("Friday has not started yet, sir. Your message is saved, and I'll tell you when there is an answer.");
    chat.live = chat.live.map((run) => ({ ...run, execution: { cause: "agent_setup_failed" } }) as LiveRunForIssue);
    await wait(14_000);
    const line = "Friday cannot start, sir: its setup needs your attention. Your message is saved. Open Friday's page to put it right.";
    expect(lastLine()).toBe(line);
    hearEverything();
    expect(line).toContain(spoken()[spoken().length - 1]);
  });

  it("asks for a new sign-in when the provider refused it, in either voice", async () => {
    setApp({ agent: { id: "agent-1", name: "Friday", paused: false } });
    const refuse = (id: string) => {
      chat.end(id, null, "failed");
      chat.runs = chat.runs.map((run) => run.runId === id
        ? { ...run, adapterType: "claude_local", errorCode: "claude_auth_required", error: "Claude sign-in failed. Sign in again and try again." } : run);
    };
    await ask();
    chat.begin("run-1");
    await wait(2_500);
    refuse("run-1");
    await wait(8_000);
    expect(lastLine()).toBe("Friday was turned away, sir: the Claude sign-in needs renewing. Sign in again from the chat, and the task can carry on.");

    view().submit("switch to ultron");
    await wait(100);
    await ask("Try again");
    chat.begin("run-2");
    await wait(2_500);
    refuse("run-2");
    await wait(8_000);
    expect(lastLine()).toBe("Friday was refused. The Claude sign-in has lapsed. Sign in again from the chat, and the work resumes.");
  });

  it("counts an answer as read once it was seen", async () => {
    const answerRead = vi.fn();
    setApp({ isWatched: () => true, answerRead });
    await ask();
    chat.begin("run-1");
    await wait(2_500);
    expect(answerRead).not.toHaveBeenCalled();
    chat.end("run-1", "The memo is ready.");
    await wait(2_500);
    hearEverything();
    await wait(2_500);
    expect(answerRead).toHaveBeenCalledTimes(1);
    expect(answerRead).toHaveBeenCalledWith(expect.objectContaining({ companyId: "company-1", agentId: "agent-1" }), "chat-1", "reply-run-1");
  });

  it("counts an answer nobody looks at as read only when it was heard to its end", async () => {
    const answerRead = vi.fn();
    setApp({ isWatched: () => false, answerRead });
    await ask();
    chat.begin("run-1");
    await wait(2_500);
    chat.end("run-1", "The memo is ready. It has two pages.");
    await wait(2_500);
    expect(answerRead).not.toHaveBeenCalled();
    hearEverything();
    await settle();
    expect(answerRead).toHaveBeenCalledTimes(1);

    await ask("And the second memo");
    chat.begin("run-2");
    await wait(2_500);
    hearEverything();
    chat.end("run-2", "The second memo is ready too.");
    await wait(2_500);
    startTalking();
    view().silence();
    await wait(2_500);
    expect(answerRead).toHaveBeenCalledTimes(1);
  });

  it("counts an answer as read that was heard while it was written", async () => {
    const answerRead = vi.fn();
    setApp({ isWatched: () => false, answerRead });
    await ask();
    chat.begin("run-1");
    await wait(2_500);
    await write("run-1", "The memo is ready. It covers the launch.", { channel: "final", delta: false });
    hearEverything();
    await settle();
    expect(spoken().slice(-2)).toEqual(["The memo is ready.", "It covers the launch."]);
    chat.end("run-1", "The memo is ready. It covers the launch.");
    await wait(2_500);
    expect(answerRead).toHaveBeenCalledTimes(1);
  });

  it("looks after the chat it asked in, so that nothing else announces the same news", async () => {
    expect(assistant.attends("chat-1")).toBe(false);
    await ask();
    expect(assistant.attends("chat-1")).toBe(true);
    expect(assistant.attends("chat-2")).toBe(false);
    chat.begin("run-1");
    await wait(2_500);
    chat.end("run-1", "The memo is ready.");
    await wait(2_500);
    // The same news still arrives for a moment.
    expect(assistant.attends("chat-1")).toBe(true);
    await wait(12_000);
    expect(assistant.attends("chat-1")).toBe(false);
  });

  it("looks after the chat before the first message has arrived there", async () => {
    let arrive!: () => void;
    chat.delay = new Promise((resolve) => { arrive = resolve; });
    await ask();
    expect(chat.sent).toEqual([]);
    expect(assistant.attends("chat-1")).toBe(true);
    arrive();
    await settle();
    expect(chat.sent).toEqual(["Draft the launch memo"]);
  });

  it("leaves the news to the app while the classic interface is open", async () => {
    await ask();
    chat.begin("run-1");
    await wait(2_500);
    assistant.stop();
    expect(assistant.attends("chat-1")).toBe(false);
    assistant.start(null);
    expect(assistant.attends("chat-1")).toBe(true);
  });

  it("stops keeping the operator waiting when it takes long", async () => {
    await ask();
    chat.begin("run-1");
    await wait(2_500);
    hearEverything();
    await settle();
    expect(view().phase).toBe("thinking");
    await wait(60_000);
    expect(view().phase).toBe("idle");
    const before = spoken().length;
    chat.end("run-1", "The memo is ready.");
    await wait(6_000);
    expect(spoken().slice(before)).toEqual(["The memo is ready."]);
  });
});

describe("its life in the window", () => {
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
    expect(spoken()).toEqual([jarvis.classicView]);
  });

  it("keeps the conversation when the interface is switched back", async () => {
    view().submit("What time is it?");
    await settle();
    assistant.stop();
    assistant.start(null);
    await wait(5_000);
    expect(link.stop).not.toHaveBeenCalled();
    expect(view().turns).toHaveLength(2);
  });

  it("shows an answer that came while it was away, without reading it out", async () => {
    view().submit("Draft the launch memo");
    await settle();
    chat.begin("run-1");
    await wait(2_500);
    assistant.stop();
    const before = spoken().length;
    chat.end("run-1", "The memo is ready.");
    await wait(60_000);
    expect(lastLine()).not.toBe("The memo is ready.");
    assistant.start(null);
    await wait(1_000);
    expect(lines()).toEqual(["> Draft the launch memo", "< The memo is ready."]);
    expect(spoken()).toHaveLength(before);
    expect(view().phase).toBe("idle");
  });

  it("forgets everything when somebody else signs in", async () => {
    view().submit("What time is it?");
    await settle();
    setApp({ accountId: "user-2" });
    await settle();
    expect(view().turns).toEqual([]);
  });
});
