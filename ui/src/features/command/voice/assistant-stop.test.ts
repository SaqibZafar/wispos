import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IssueComment } from "@paperclipai/shared";
import type { TranscriptEntry } from "@/adapters";
import type { RunForIssue } from "@/api/activity";
import { ApiError } from "@/api/client";
import type { LiveRunForIssue } from "@/api/heartbeats";
import type { EngineEvent, EngineRequest } from "../contract";
import { DEFAULT_COMMAND_PREFERENCES, updateCommandPreferences } from "../preferences";
import { Assistant } from "./assistant";
import type { MicrophoneEvents } from "./audio/microphone";
import type { SpeakerEvents } from "./audio/speaker";
import type { ChatGateway } from "./brain/agent-chat";
import type { AssistantApp } from "./brain/local-commands";
import { PERSONA_COPY } from "./copy";
import { NO_ENGINE, type EngineLinkEvents } from "./engine-link";

const jarvis = PERSONA_COPY.jarvis;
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

/** The agent's chat as the server keeps it, with what Stop can do to it. */
class FakeChat implements ChatGateway {
  live: LiveRunForIssue[] = [];
  runs: RunForIssue[] = [];
  comments: IssueComment[] = [];
  sent: string[] = [];
  unread = new Set<string>();
  takenBack: string[] = [];
  cancelled: string[] = [];
  refuseCancel: unknown = null;
  send = async (_target: unknown, body: string) => {
    const id = `ask-${this.sent.push(body)}`;
    this.unread.add(id);
    return { chatId: "chat-1", comment: { id, createdAt: new Date() } };
  };
  liveRuns = async () => this.live;
  recentRuns = async () => this.runs;
  commentsAfter = async () => this.comments;
  hasOpenQuestion = async () => false;
  takeBack = async (_chatId: string, commentId: string) => {
    if (!this.unread.delete(commentId)) return false;
    this.takenBack.push(commentId);
    return true;
  };
  cancelRun = async (runId: string) => {
    if (this.refuseCancel) throw this.refuseCancel;
    this.cancelled.push(runId);
    this.end(runId, null, "cancelled");
    return { status: "cancelled" };
  };

  begin(id: string, comment = `ask-${this.sent.length}`) {
    this.unread.delete(comment);
    const run = { id, agentId: "agent-1", status: "running", createdAt: new Date().toISOString(), contextCommentId: comment };
    this.live = [run as LiveRunForIssue];
    this.runs = [{ ...run, runId: id, wakeCommentIds: [comment] } as unknown as RunForIssue, ...this.runs];
  }
  end(id: string, reply: string | null, status = "succeeded") {
    this.live = this.live.filter((run) => run.id !== id);
    this.runs = this.runs.map((run) => run.runId === id ? { ...run, status } : run);
    if (reply !== null) this.comments = [...this.comments, { id: `reply-${id}`, body: reply, authorAgentId: "agent-1", createdByRunId: id, createdAt: new Date() } as IssueComment];
  }
}

let link: FakeLink;
let speaker: FakeSpeaker;
let chat: FakeChat;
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
const setApp = (over: Partial<AssistantApp>) => {
  app = { ...app, ...over };
  assistant.setApp(app);
};
const ask = async (text = "Draft the launch memo") => {
  view().submit(text);
  await settle();
};
/** The agent writes, and the first words are being read out. */
const readingAloud = async (runId: string) => {
  assistant.receiveTranscript(runId, [{ kind: "assistant", ts: new Date().toISOString(), text: "The memo is under way. It covers the launch. ", delta: true, channel: "final" } as TranscriptEntry]);
  await settle();
  startTalking();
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
    microphone: (events) => new FakeMicrophone(events),
    chat,
  });
  app = {
    accountId: "user-1", company: { id: "company-1", name: "Acme" }, agent: { id: "agent-1", name: "Friday", paused: false },
    hasAgents: true, loading: false, problem: null, liveEvents: false, microphoneInUse: false,
    readStatus: vi.fn(), readWaiting: vi.fn(),
    open: vi.fn(), back: vi.fn(), openSetup: vi.fn(), messageSent: vi.fn(),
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
  it("only silences while the agent's words are read aloud, and stops the work the next time", async () => {
    await ask();
    chat.begin("run-1");
    await wait(2_500);
    hearEverything();
    await readingAloud("run-1");
    expect(view().phase).toBe("speaking");

    view().interrupt();
    await wait(3_000);
    expect(speaker.stop).toHaveBeenCalled();
    expect(chat.cancelled).toEqual([]);
    expect(view().background).toEqual([{ agentId: "agent-1", agentName: "Friday" }]);

    view().interrupt();
    await wait(3_000);
    expect(chat.cancelled).toEqual(["run-1"]);
    expect(lastLine()).toBe(jarvis.stopped);
    expect(view().background).toEqual([]);
  });

  it("stops the request being waited for while only the acknowledgement is said, and confirms it", async () => {
    await ask();
    await wait(1_300);
    expect(jarvis.acknowledge).toContain(lastLine());
    startTalking();
    chat.begin("run-1");
    await wait(2_500);

    view().interrupt();
    await settle();
    expect(lastTurn()).toMatchObject({ text: jarvis.stopping, live: true });
    expect(lines().filter((line) => jarvis.acknowledge.includes(line))).toEqual([]);
    expect(view().stopping).toBe(true);
    expect(view().phase).not.toBe("speaking");

    await wait(3_000);
    expect(chat.cancelled).toEqual(["run-1"]);
    expect(lastTurn()).toMatchObject({ text: jarvis.stopped, live: false });
    expect(spoken()[spoken().length - 1]).toBe(jarvis.stopped);
    expect(view().stopping).toBe(false);
    expect(assistant.followedRuns.get()).toEqual([]);
    // The cancelled run is not reported as a failure afterwards.
    await wait(20_000);
    expect(lastLine()).toBe(jarvis.stopped);
  });

  it("takes the message back when the agent has not read it yet", async () => {
    await ask();
    view().interrupt();
    await wait(3_000);
    expect(chat.takenBack).toEqual(["ask-1"]);
    expect(chat.cancelled).toEqual([]);
    expect(lastLine()).toBe(jarvis.stopped);
  });

  it("stops what works in the background once nobody waits for it", async () => {
    await ask();
    chat.begin("run-1");
    await wait(2_500);
    hearEverything();
    await wait(60_000);
    expect(view().phase).toBe("idle");
    expect(view().background).toEqual([{ agentId: "agent-1", agentName: "Friday" }]);
    view().interrupt();
    await wait(3_000);
    expect(chat.cancelled).toEqual(["run-1"]);
    expect(view().background).toEqual([]);
  });

  it("stops the background work from the bar's button", async () => {
    await ask();
    chat.begin("run-1");
    await wait(2_500);
    hearEverything();
    await wait(60_000);
    view().stopWork();
    await wait(3_000);
    expect(chat.cancelled).toEqual(["run-1"]);
  });
});

describe("Stop, by its words", () => {
  it("keeps to the voice for “stop talking”, and the work goes on in the background", async () => {
    await ask();
    await wait(1_300);
    startTalking();
    chat.begin("run-1");
    await wait(2_500);
    view().submit("Stop talking");
    await wait(3_000);
    expect(chat.cancelled).toEqual([]);
    expect(chat.takenBack).toEqual([]);
    expect(view().background).toEqual([{ agentId: "agent-1", agentName: "Friday" }]);
  });

  it("stops the voice and the awaited work for “cancel that”, even while words are read", async () => {
    await ask();
    chat.begin("run-1");
    await wait(2_500);
    hearEverything();
    await readingAloud("run-1");
    view().submit("Cancel that");
    await wait(3_000);
    expect(chat.cancelled).toEqual(["run-1"]);
    expect(lastLine()).toBe(jarvis.stopped);
  });

  it("stops the work on an explicit order while something is read, by name too", async () => {
    await ask();
    chat.begin("run-1");
    await wait(2_500);
    hearEverything();
    await readingAloud("run-1");
    view().submit("Stop the agent");
    await wait(3_000);
    expect(chat.cancelled).toEqual(["run-1"]);

    await ask("Write the press release");
    chat.begin("run-2");
    await wait(2_500);
    view().submit("Jarvis, stop Friday");
    await wait(3_000);
    expect(chat.cancelled).toEqual(["run-1", "run-2"]);
  });

  it("says so when an order to stop finds nothing running", async () => {
    view().submit("Stop everything");
    await settle();
    expect(lastLine()).toBe(jarvis.nothingRunning);
    view().submit("Stop Friday");
    await settle();
    expect(lastLine()).toBe(jarvis.nothingRunning);
    expect(chat.sent).toEqual([]);
  });

  it("still passes on a request that only begins with stop", async () => {
    await ask("Stop the deployment");
    expect(chat.sent).toEqual(["Stop the deployment"]);
  });
});

describe("when stopping does not go to plan", () => {
  it("says why the agent could not be stopped", async () => {
    await ask();
    chat.begin("run-1");
    await wait(2_500);
    chat.refuseCancel = new ApiError("Forbidden", 403, { error: "You may not stop this run" });
    view().interrupt();
    await wait(3_000);
    expect(lastLine()).toBe("I couldn't stop Friday, sir. You may not stop this run.");
    expect(view().stopping).toBe(false);
  });

  it("shows an answer that came just before, without reading it aloud", async () => {
    await ask();
    chat.begin("run-1");
    await wait(2_500);
    hearEverything();
    chat.end("run-1", "The memo is ready.");
    const before = spoken().length;
    view().interrupt();
    await wait(5_000);
    expect(lines()).toContain("The memo is ready.");
    expect(spoken().slice(before)).not.toContain("The memo is ready.");
    expect(lastLine()).toBe(jarvis.tooLate);
  });

  it("drops the requests but cancels nothing when the organization or the account changes", async () => {
    await ask();
    chat.begin("run-1");
    await wait(2_500);
    setApp({ company: { id: "company-2", name: "Globex" } });
    await wait(10_000);
    expect(assistant.followedRuns.get()).toEqual([]);
    expect(view().background).toEqual([]);

    setApp({ company: { id: "company-1", name: "Acme" } });
    await ask("Try again");
    chat.begin("run-2");
    await wait(2_500);
    setApp({ accountId: "user-2" });
    await wait(10_000);
    expect(chat.cancelled).toEqual([]);
    expect(chat.takenBack).toEqual([]);
  });
});

describe("names that are no name at all", () => {
  it("passes them to the agent once the app's lists do not know them", async () => {
    setApp({ findNamed: vi.fn(async () => null) });
    await ask("Open the pod bay doors");
    expect(chat.sent).toEqual(["Open the pod bay doors"]);
    await ask("Open tasks for the launch");
    expect(chat.sent).toEqual(["Open the pod bay doors", "Open tasks for the launch"]);
  });
});
