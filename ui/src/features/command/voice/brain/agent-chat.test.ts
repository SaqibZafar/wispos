import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IssueComment, LiveEvent } from "@paperclipai/shared";
import type { RunForIssue } from "@/api/activity";
import { ApiError } from "@/api/client";
import type { LiveRunForIssue } from "@/api/heartbeats";
import { AgentChat, type AskOutcome, type ChatGateway } from "./agent-chat";

const AGENT = "agent-1";
const CHAT = "chat-1";
const START = Date.parse("2026-12-24T10:00:00Z");
const at = (seconds: number) => new Date(START + seconds * 1_000).toISOString();

/** A small stand-in for the server: tests change it and let time pass. */
class Server implements ChatGateway {
  live: LiveRunForIssue[] = [];
  runs: RunForIssue[] = [];
  comments: IssueComment[] = [];
  /** When the open question was asked. */
  questionAt: number | null = null;
  sent: string[] = [];
  failSend: unknown[] = [];

  send = vi.fn(async (_target: unknown, body: string, _requestId: string) => {
    const failure = this.failSend.shift();
    if (failure) throw failure;
    const comment = { id: `ask-${this.sent.push(body)}`, createdAt: new Date() };
    return { chatId: CHAT, comment };
  });
  liveRuns = vi.fn(async () => this.live);
  recentRuns = vi.fn(async () => this.runs);
  commentsAfter = vi.fn(async () => this.comments);
  hasOpenQuestion = vi.fn(async (_chatId: string, since: number) => this.questionAt !== null && this.questionAt >= since);
  takeBack = vi.fn(async () => false);
  cancelRun = vi.fn(async () => null);

  startRun(id: string, commentIds: string[], over: Partial<LiveRunForIssue> = {}) {
    this.live = [...this.live, { id, agentId: AGENT, status: "running", createdAt: new Date().toISOString(), contextCommentId: commentIds[0], ...over } as LiveRunForIssue];
    this.runs = [{ runId: id, agentId: AGENT, status: "running", createdAt: new Date().toISOString(), wakeCommentIds: commentIds } as RunForIssue, ...this.runs];
  }
  endRun(id: string, over: Partial<RunForIssue> = {}) {
    this.live = this.live.filter((run) => run.id !== id);
    this.runs = this.runs.map((run) => run.runId === id ? { ...run, status: "succeeded", ...over } : run);
  }
  reply(id: string, body: string, runId: string | null, over: Partial<IssueComment> = {}) {
    this.comments = [...this.comments, { id, body, authorAgentId: AGENT, createdByRunId: runId, createdAt: new Date(), ...over } as IssueComment];
  }
}

describe("AgentChat", () => {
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
      onRun: (ids, run) => { if (!log.includes(`run ${run.id} for ${ids.join("+")}`)) log.push(`run ${run.id} for ${ids.join("+")}`); },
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

  const ask = async (id: string) => {
    await chat.ask(id, { companyId: "company-1", agentId: AGENT }, `Question ${id}`);
  };
  const pass = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1_000);

  it("follows a request from its run to its reply", async () => {
    await ask("A");
    server.startRun("run-1", ["ask-1"]);
    await pass(1);
    server.reply("receipt", "On it.", null, { origin: "fast_response" });
    server.reply("reply-1", "Done.", "run-1");
    server.endRun("run-1");
    await pass(3);
    expect(log).toEqual(["sent A", "run run-1 for A", "reply reply-1 for A", "settled A answered"]);
    const calls = server.liveRuns.mock.calls.length;
    await pass(600);
    expect(server.liveRuns.mock.calls.length).toBe(calls);
  });

  it("keeps overlapping requests and their answers apart", async () => {
    await ask("A");
    server.startRun("run-1", ["ask-1"]);
    await pass(1);
    await ask("B");
    await pass(2);
    server.reply("reply-1", "Answer to A", "run-1");
    server.endRun("run-1");
    await pass(3);
    server.startRun("run-2", ["ask-2"]);
    await pass(3);
    server.reply("reply-2", "Answer to B", "run-2");
    server.endRun("run-2");
    await pass(3);
    expect(log.filter((line) => !line.startsWith("sent"))).toEqual([
      "run run-1 for A", "reply reply-1 for A", "settled A answered", "run run-2 for B", "reply reply-2 for B", "settled B answered",
    ]);
  });

  it("gives one answer to several requests a single run took together", async () => {
    await ask("A");
    await ask("B");
    server.startRun("run-1", ["ask-2", "ask-1"]);
    server.reply("reply-1", "Both done.", "run-1");
    server.endRun("run-1");
    await pass(3);
    expect(log.slice(2)).toEqual(["reply reply-1 for A+B", "settled A answered", "settled B answered"]);
  });

  it("credits a running run's answer to a message that joined it", async () => {
    server.startRun("run-0", ["someone-else"]);
    await pass(5);
    await ask("A");
    await pass(3);
    server.reply("reply-1", "Covers it all.", "run-0");
    server.endRun("run-0");
    await pass(12);
    expect(log).toEqual(["sent A", "reply reply-1 for A", "settled A answered"]);
  });

  it("does not repeat an answer for a message that joined the run of another one", async () => {
    await ask("A");
    server.startRun("run-1", ["ask-1"]);
    await pass(1);
    await ask("B");
    await pass(2);
    server.reply("reply-1", "Covers both.", "run-1");
    server.endRun("run-1");
    await pass(12);
    expect(log.filter((line) => !line.startsWith("sent"))).toEqual(["run run-1 for A", "reply reply-1 for A", "settled A answered", "settled B answered"]);
  });

  it("explains a run that failed, had a question, or said nothing", async () => {
    await ask("A");
    server.startRun("run-1", ["ask-1"]);
    server.endRun("run-1", { status: "failed", error: "The model provider rejected the key.\nMore" });
    await pass(3);
    expect(outcomes.A).toEqual({ kind: "failed", reason: "The model provider rejected the key." });

    await ask("B");
    server.startRun("run-2", ["ask-2"]);
    server.questionAt = Date.now();
    server.endRun("run-2");
    await pass(5);
    expect(outcomes.B).toEqual({ kind: "needs-answer" });

    // That question is still open, but it is not what came of the next request.
    await ask("C");
    server.startRun("run-3", ["ask-3"]);
    server.endRun("run-3");
    await pass(5);
    expect(outcomes.C).toEqual({ kind: "no-reply" });
  });

  it("waits for an answer that is saved just after its run has ended", async () => {
    server.questionAt = START - 60_000;
    await ask("A");
    server.startRun("run-1", ["ask-1"]);
    await pass(1);
    server.endRun("run-1");
    chat.receiveLiveEvent({ type: "heartbeat.run.status", payload: { agentId: AGENT } } as unknown as LiveEvent);
    await pass(0.2);
    expect(log).toEqual(["sent A", "run run-1 for A"]);
    server.reply("reply-1", "Done.", "run-1");
    await pass(3);
    expect(log).toEqual(["sent A", "run run-1 for A", "reply reply-1 for A", "settled A answered"]);
  });

  it("names a refused sign-in instead of passing on the raw error", async () => {
    await ask("A");
    server.startRun("run-1", ["ask-1"]);
    server.endRun("run-1", { status: "failed", adapterType: "claude_local", errorCode: "claude_auth_required", error: "Claude sign-in failed. Sign in again and try again." });
    await pass(3);
    expect(outcomes.A).toEqual({ kind: "sign-in", tool: "Claude" });

    await ask("B");
    server.startRun("run-2", ["ask-2"]);
    server.endRun("run-2", { status: "failed", adapterType: "codex_local", errorCode: "adapter_failed", error: "401 token expired",
      resultJson: { providerFailure: { schema: "paperclip.provider-failure.v1", provider: "openai", category: "authentication", phase: "startup", message: "401 token expired", retryability: "requires_action" } } });
    await pass(3);
    expect(outcomes.B).toEqual({ kind: "sign-in", tool: "Codex" });
  });

  it("waits for a scheduled retry instead of reporting its failure", async () => {
    await ask("A");
    server.startRun("run-1", ["ask-1"]);
    server.endRun("run-1", { status: "failed", scheduledRetryAt: at(60) });
    await pass(20);
    expect(outcomes.A).toBeUndefined();
  });

  it("says once that nothing has started, and still finds a late answer", async () => {
    await ask("A");
    await pass(30);
    expect(log).toEqual(["sent A", "not started A"]);
    server.startRun("run-1", ["ask-1"]);
    await pass(3);
    server.reply("reply-1", "Back now.", "run-1");
    server.endRun("run-1");
    await pass(3);
    expect(log.slice(2)).toEqual(["run run-1 for A", "reply reply-1 for A", "settled A answered"]);
  });

  it("says that a queued run has not started, that its agent needs repair, and still finds the answer", async () => {
    await ask("A");
    server.startRun("run-1", ["ask-1"], { status: "queued" });
    await pass(5);
    expect(log).toEqual(["sent A", "run run-1 for A"]);
    await pass(10);
    expect(log.slice(2)).toEqual(["not started A"]);
    server.live = server.live.map((run) => ({ ...run, execution: { cause: "agent_setup_failed" } }) as LiveRunForIssue);
    await pass(30);
    expect(log.slice(3)).toEqual(["setup failed A"]);

    server.live = server.live.map((run) => ({ ...run, status: "running", execution: null }));
    await pass(10);
    server.reply("reply-1", "Done.", "run-1");
    server.endRun("run-1");
    await pass(6);
    expect(log.slice(4)).toEqual(["reply reply-1 for A", "settled A answered"]);
  });

  it("does not wait for ever for a queued run", async () => {
    await ask("A");
    server.startRun("run-1", ["ask-1"], { status: "queued" });
    await pass(3 * 60 * 60 + 60);
    expect(outcomes.A).toEqual({ kind: "lost" });
  });

  it("leaves a message alone whose run waits behind the run of an earlier one", async () => {
    await ask("A");
    server.startRun("run-1", ["ask-1"]);
    await pass(1);
    await ask("B");
    server.startRun("run-2", ["ask-2"], { status: "queued" });
    await pass(30);
    expect(log.some((line) => line.startsWith("not started"))).toBe(false);
  });

  it("sends an uncertain message once more under the same request id, then admits it does not know", async () => {
    server.failSend = [new TypeError("Failed to fetch")];
    const first = ask("A");
    await pass(1);
    await first;
    expect(server.send).toHaveBeenCalledTimes(2);
    expect(server.send.mock.calls[0]![2]).toBe(server.send.mock.calls[1]![2]);
    expect(log).toEqual(["sent A"]);

    server.failSend = [new ApiError("Bad gateway", 502, null), new ApiError("Bad gateway", 502, null)];
    const second = ask("B");
    await pass(1);
    await second;
    expect(outcomes.B).toMatchObject({ kind: "unsent", certain: false });

    server.failSend = [new ApiError("Task is paused. Resume it before sending a message.", 409, { error: "Task is paused. Resume it before sending a message." })];
    await ask("C");
    expect(outcomes.C).toEqual({ kind: "unsent", certain: true, reason: "Task is paused. Resume it before sending a message." });
  });

  it("asks nothing while it is paused, and finds what came meanwhile", async () => {
    await ask("A");
    server.startRun("run-1", ["ask-1"]);
    await pass(1);
    chat.pause();
    const calls = server.liveRuns.mock.calls.length;
    server.reply("reply-1", "Done.", "run-1");
    server.endRun("run-1");
    await pass(600);
    expect(server.liveRuns.mock.calls.length).toBe(calls);
    chat.resume();
    await pass(1);
    expect(log.slice(-2)).toEqual(["reply reply-1 for A", "settled A answered"]);
  });

  it("does not take up a message again that was on its way when everything was cleared", async () => {
    const sending = ask("A");
    chat.clear();
    await sending;
    await pass(5);
    expect(log).toEqual([]);
    expect(server.liveRuns).not.toHaveBeenCalled();
  });

  it("looks again as soon as a live event concerns the chat", async () => {
    await ask("A");
    server.startRun("run-1", ["ask-1"]);
    await pass(1);
    server.reply("reply-1", "Done.", "run-1");
    server.endRun("run-1");
    chat.receiveLiveEvent({ type: "activity.logged", payload: { entityId: CHAT, action: "issue.comment_added" } } as unknown as LiveEvent);
    await pass(0.1);
    expect(outcomes.A).toEqual({ kind: "answered" });
  });
});
