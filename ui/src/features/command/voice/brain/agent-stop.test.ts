import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IssueComment } from "@paperclipai/shared";
import type { RunForIssue } from "@/api/activity";
import { ApiError } from "@/api/client";
import type { LiveRunForIssue } from "@/api/heartbeats";
import { AgentChat, type AskOutcome, type ChatGateway } from "./agent-chat";

const AGENT = "agent-1";
const CHAT = "chat-1";
const START = Date.parse("2026-12-24T10:00:00Z");

/** The server as far as stopping goes: unread messages can be taken back, runs can be cancelled. */
class Server implements ChatGateway {
  live: LiveRunForIssue[] = [];
  runs: RunForIssue[] = [];
  comments: IssueComment[] = [];
  /** Messages no run has read yet. */
  unread = new Set<string>();
  sent: string[] = [];
  /** A run keeps going this long after it was told to stop. */
  stopsAfter = 0;
  refuseCancel: unknown = null;
  /** A send waits for this, when it is set. */
  sendGate: Promise<void> | null = null;

  send = vi.fn(async (_target: unknown, body: string) => {
    if (this.sendGate) await this.sendGate;
    const id = `ask-${this.sent.push(body)}`;
    this.unread.add(id);
    return { chatId: CHAT, comment: { id, createdAt: new Date() } };
  });
  liveRuns = vi.fn(async () => this.live);
  recentRuns = vi.fn(async () => this.runs);
  commentsAfter = vi.fn(async () => this.comments);
  hasOpenQuestion = vi.fn(async () => false);
  takeBack = vi.fn(async (_chatId: string, commentId: string) => this.unread.delete(commentId));
  cancelRun = vi.fn(async (runId: string) => {
    if (this.refuseCancel) throw this.refuseCancel;
    if (this.stopsAfter > 0) {
      setTimeout(() => this.finish(runId, "cancelled"), this.stopsAfter);
      return { status: "running" };
    }
    this.finish(runId, "cancelled");
    return { status: "cancelled" };
  });

  startRun(id: string, commentIds: string[], over: Partial<LiveRunForIssue> = {}) {
    for (const comment of commentIds) this.unread.delete(comment);
    this.live = [...this.live, { id, agentId: AGENT, status: "running", createdAt: new Date().toISOString(), contextCommentId: commentIds[0], ...over } as LiveRunForIssue];
    this.runs = [{ runId: id, agentId: AGENT, status: "running", createdAt: new Date().toISOString(), wakeCommentIds: commentIds } as RunForIssue, ...this.runs];
  }
  finish(id: string, status = "succeeded") {
    this.live = this.live.filter((run) => run.id !== id);
    this.runs = this.runs.map((run) => run.runId === id ? { ...run, status } : run);
  }
  reply(id: string, body: string, runId: string) {
    this.comments = [...this.comments, { id, body, authorAgentId: AGENT, createdByRunId: runId, createdAt: new Date() } as IssueComment];
  }
}

describe("stopping a request", () => {
  let server: Server;
  let chat: AgentChat;
  let log: string[];
  let outcomes: Record<string, AskOutcome>;

  beforeEach(() => {
    vi.useFakeTimers({ now: START });
    server = new Server();
    log = [];
    outcomes = {};
    chat = new AgentChat(server, {
      onChat: () => undefined,
      onSent: (id) => { log.push(`sent ${id}`); },
      onRun: () => undefined,
      onReply: (ids, reply) => { log.push(`reply ${reply.id} for ${ids.join("+")}`); },
      onNotStarted: (id) => { log.push(`not started ${id}`); },
      onSetupFailed: (id) => { log.push(`setup failed ${id}`); },
      onSettled: (id, outcome) => { log.push(`settled ${id} ${outcome.kind}`); outcomes[id] = outcome; },
    }, () => false);
  });
  afterEach(() => {
    chat.clear();
    vi.useRealTimers();
  });

  const ask = (id: string) => chat.ask(id, { companyId: "company-1", agentId: AGENT }, `Question ${id}`);
  const pass = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1_000);

  it("takes back a message the agent has not read yet, and cancels nothing", async () => {
    await ask("A");
    await pass(1);
    chat.stop(["A"]);
    await pass(1);
    expect(server.takeBack).toHaveBeenCalledWith(CHAT, "ask-1");
    expect(server.cancelRun).not.toHaveBeenCalled();
    expect(outcomes.A).toEqual({ kind: "stopped" });
  });

  it("cancels the run that works on it, and says so once that run has ended", async () => {
    await ask("A");
    server.startRun("run-1", ["ask-1"]);
    await pass(3);
    server.stopsAfter = 4_000;
    chat.stop(["A"]);
    await pass(2);
    expect(server.cancelRun).toHaveBeenCalledWith("run-1");
    expect(outcomes.A).toBeUndefined();
    await pass(4);
    expect(outcomes.A).toEqual({ kind: "stopped" });
    expect(log).not.toContain("settled A failed");
  });

  it("never cancels a run that also works on something else that was asked", async () => {
    await ask("A");
    await ask("B");
    server.startRun("run-1", ["ask-1", "ask-2"]);
    await pass(3);
    chat.stop(["A"]);
    await pass(3);
    expect(server.cancelRun).not.toHaveBeenCalled();
    expect(outcomes.A).toEqual({ kind: "stop-failed", reason: null, shared: true });

    // A message typed on the chat page is something else that was asked, too.
    server.startRun("run-2", ["typed-on-the-page"]);
    await pass(2);
    await ask("C");
    server.unread.delete("ask-3");
    server.live = server.live.map((run) => run.id === "run-2" ? { ...run, contextWakeCommentId: "ask-3" } : run);
    await pass(3);
    chat.stop(["C"]);
    await pass(3);
    expect(server.cancelRun).not.toHaveBeenCalled();
    expect(outcomes.C).toMatchObject({ kind: "stop-failed", shared: true });
  });

  it("cancels a run that starts late for a stopped request, but not one for anything else", async () => {
    await ask("A");
    server.startRun("run-1", ["ask-1"]);
    await pass(3);
    chat.stop(["A"]);
    await pass(2);
    expect(outcomes.A).toEqual({ kind: "stopped" });
    // The server promotes what waited behind the cancelled run.
    server.startRun("run-2", ["ask-1"]);
    server.startRun("run-3", ["someone-else"]);
    await pass(3);
    expect(server.cancelRun.mock.calls.map(([id]) => id)).toEqual(["run-1", "run-2"]);
    await pass(120);
    server.startRun("run-4", ["ask-1"]);
    await pass(30);
    expect(server.cancelRun).toHaveBeenCalledTimes(2);
  });

  it("gives the reason when the run cannot be stopped", async () => {
    await ask("A");
    server.startRun("run-1", ["ask-1"]);
    await pass(3);
    server.refuseCancel = new ApiError("Forbidden", 403, { error: "You may not stop this run" });
    chat.stop(["A"]);
    await pass(3);
    expect(outcomes.A).toEqual({ kind: "stop-failed", reason: "You may not stop this run", shared: false });
  });

  it("hands over an answer that came just before, instead of claiming to have stopped it", async () => {
    await ask("A");
    server.startRun("run-1", ["ask-1"]);
    await pass(3);
    server.finish("run-1");
    server.reply("reply-1", "Done already.", "run-1");
    chat.stop(["A"]);
    await pass(5);
    expect(server.cancelRun).not.toHaveBeenCalled();
    expect(log.slice(-2)).toEqual(["reply reply-1 for A", "settled A answered"]);
  });

  it("stops a request whose message is still on its way", async () => {
    let arrive!: () => void;
    server.sendGate = new Promise((resolve) => { arrive = resolve; });
    const sending = ask("A");
    chat.stop(["A"]);
    arrive();
    await sending;
    await pass(2);
    expect(server.takeBack).toHaveBeenCalledWith(CHAT, "ask-1");
    expect(outcomes.A).toEqual({ kind: "stopped" });
  });

  it("cancels nothing when everything is dropped", async () => {
    await ask("A");
    server.startRun("run-1", ["ask-1"]);
    await pass(3);
    chat.clear();
    await pass(60);
    expect(server.takeBack).not.toHaveBeenCalled();
    expect(server.cancelRun).not.toHaveBeenCalled();
  });
});
