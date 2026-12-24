import { readProviderFailure, runFailureSummaryLine, type IssueComment, type LiveEvent } from "@paperclipai/shared";
import type { RunForIssue } from "@/api/activity";
import { describeError } from "@/api/errors";
import type { LiveRunForIssue } from "@/api/heartbeats";
import { classifySendFailure } from "@/lib/pending-send";
import { createUuid } from "@/lib/uuid";
import { RUN_END_COPY, STOP_TIMEOUT } from "../copy";

export interface AskTarget {
  companyId: string;
  agentId: string;
}

export interface AgentReply {
  id: string;
  chatId: string;
  body: string;
}

export type AskOutcome =
  | { kind: "answered" }
  /** `certain: false`: it may have arrived all the same, so it must not simply be sent again. */
  | { kind: "unsent"; certain: boolean; reason: string }
  | { kind: "failed"; reason: string | null }
  /** The provider turned the agent's sign-in away; `tool` names it when known. */
  | { kind: "sign-in"; tool: string | null }
  | { kind: "needs-answer" }
  | { kind: "no-reply" }
  /** Too long ago to keep looking; the chat still shows an answer. */
  | { kind: "lost" }
  /** Taken back before it was read, or its run was cancelled and has ended. */
  | { kind: "stopped" }
  /** `shared`: its run also works on something else that was asked, so it was left running. */
  | { kind: "stop-failed"; reason: string | null; shared: boolean };

export interface AgentChatEvents {
  /** The chat a message goes to, known before the message is there. */
  onChat: (askId: string, chatId: string) => void;
  onSent: (askId: string, chatId: string) => void;
  /** A run is working on these requests; its transcript is the reply being written. */
  onRun: (askIds: readonly string[], run: LiveRunForIssue) => void;
  onReply: (askIds: readonly string[], reply: AgentReply) => void;
  /** The message is saved, but nothing has picked it up. It is still being watched. */
  onNotStarted: (askId: string) => void;
  /** The message is saved, but the agent cannot start until somebody repairs its setup. It is still being watched. */
  onSetupFailed: (askId: string) => void;
  onSettled: (askId: string, outcome: AskOutcome) => void;
}

/** The chat endpoints this needs, so its bookkeeping can be tested without them. */
export interface ChatGateway {
  send: (target: AskTarget, body: string, requestId: string, onChat: (chatId: string) => void) => Promise<{ chatId: string; comment: Pick<IssueComment, "id" | "createdAt"> }>;
  liveRuns: (chatId: string) => Promise<LiveRunForIssue[]>;
  recentRuns: (chatId: string) => Promise<RunForIssue[]>;
  commentsAfter: (chatId: string, commentId: string) => Promise<IssueComment[]>;
  /** Whether a question asked at or after `since` (server time) still waits for an answer. */
  hasOpenQuestion: (chatId: string, since: number) => Promise<boolean>;
  /** Takes back a message no run has read yet; false when it is no longer waiting. */
  takeBack: (chatId: string, commentId: string) => Promise<boolean>;
  /** Asks the run to stop; resolves with the status it has then. */
  cancelRun: (runId: string) => Promise<{ status: string } | null>;
}

interface Stopping {
  since: number;
  /** Null while it is being taken back. */
  tookBack: boolean | null;
  /** Why it could not be taken back, when that was not simply because it was read. */
  error: string | null;
}

/** What has been stopped in a chat, so that a run that starts for it later is stopped too. */
interface Fence {
  asks: Set<string>;
  comments: Set<string>;
  /** Runs asked to stop, and the requests they served. */
  cancelled: Map<string, Set<string>>;
  /** Runs left alone because they also serve something else. */
  shared: Set<string>;
  failed: Map<string, string | null>;
  until: number;
}

interface Ask {
  id: string;
  commentId: string;
  /** Server time of the message; runs and replies are compared with it. */
  postedAt: number;
  sentAt: number;
  replied: boolean;
  /** When its run was first seen to have ended without a reply. */
  endedAt: number | null;
  toldNotStarted: boolean;
  toldSetupFailed: boolean;
  stopping: Stopping | null;
}

interface Chat {
  id: string;
  agentId: string;
  asks: Ask[];
  /** Replies already looked at, by comment id, and whether one of the requests got them. */
  delivered: Map<string, boolean>;
  asksByRun: Map<string, Set<string>>;
  /** Since when no run of the agent is active here; null while one is. */
  quietSince: number | null;
  reading: boolean;
  readAgain: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  fence: Fence | null;
}

const SEND_RETRY_MS = 800;
/** One run ends and the next is queued in separate steps; a verdict waits this long for the second. */
const QUIET_MS = 5_000;
const NOT_STARTED_MS = 9_000;
/** The server saves a run's closing words as a message shortly after the run itself has ended. */
const REPLY_LAG_MS = 3_000;
const GIVE_UP_MS = 3 * 60 * 60_000;
/** A run told to stop that is still going after this is reported as not stopped. */
const STOP_CONFIRM_MS = 30_000;
/** After a Stop, a run that the server starts for the stopped messages is stopped as well. */
const FENCE_MS = 90_000;
const FAILED = new Set(["failed", "timed_out", "cancelled", "interrupted"]);
const AUTH_REQUIRED = /^(?:(acpx|claude|codex|grok|opencode|gemini|kimi|pi|cursor|copilot)_auth_required|adapter_auth_missing|provider_invalid_credentials|authentication_required|auth_required|refresh_token_(?:reused|expired|invalidated))$/i;
const SIGN_IN_TOOLS: Record<string, string> = { claude: "Claude", claude_local: "Claude", anthropic: "Claude", codex: "Codex", codex_local: "Codex", openai: "OpenAI" };

/** A failed run whose provider refused the sign-in, by the same signals the server repairs; null for any other failure. */
export function refusedSignIn(run: Pick<RunForIssue, "adapterType" | "errorCode" | "resultJson">): { tool: string | null } | null {
  const code = run.errorCode?.match(AUTH_REQUIRED);
  const failure = readProviderFailure(run.resultJson?.providerFailure);
  if (!code && failure?.category !== "authentication") return null;
  return { tool: SIGN_IN_TOOLS[code?.[1]?.toLowerCase() ?? ""] ?? SIGN_IN_TOOLS[run.adapterType] ?? SIGN_IN_TOOLS[failure?.provider ?? ""] ?? null };
}

const time = (value: string | Date | null | undefined) => value ? new Date(value).getTime() : 0;
const runComments = (run: Partial<RunForIssue & LiveRunForIssue>) => new Set([
  run.contextCommentId, run.contextWakeCommentId, run.wakeCommentId, ...(run.wakeCommentIds ?? []), ...(run.firstTurnCommentIds ?? []),
]);

/**
 * Sends requests to the agent's chat and works out which answer belongs to
 * which request. Requests can overlap: a message sent during a run waits for
 * the next one, and one run may answer several messages.
 */
export class AgentChat {
  private readonly chats = new Map<string, Chat>();
  private readonly stopOnArrival = new Set<string>();
  private paused = false;
  /** Raised by `clear()`, so a message that was on its way then is not taken up again. */
  private era = 0;

  constructor(
    private readonly gateway: ChatGateway,
    private readonly events: AgentChatEvents,
    /** With live events every change arrives by itself, and polling is only a safety net. */
    private readonly hasLiveEvents: () => boolean,
  ) {}

  async ask(id: string, target: AskTarget, body: string): Promise<void> {
    const { era } = this;
    const requestId = createUuid();
    const attempt = () => this.gateway.send(target, body, requestId, (chatId) => {
      if (era === this.era) this.events.onChat(id, chatId);
    });
    try {
      const { chatId, comment } = await attempt().catch(async (error: unknown) => {
        if (classifySendFailure(error) !== "pending") throw error;
        await new Promise((resolve) => setTimeout(resolve, SEND_RETRY_MS));
        // The same request id: the server recognises a message it already has.
        return attempt();
      });
      if (era !== this.era) return;
      let chat = this.chats.get(chatId);
      if (!chat) {
        chat = {
          id: chatId, agentId: target.agentId, asks: [], delivered: new Map(), asksByRun: new Map(),
          quietSince: null, reading: false, readAgain: false, timer: undefined, fence: null,
        };
        this.chats.set(chatId, chat);
      }
      chat.asks.push({
        id, commentId: comment.id, postedAt: time(comment.createdAt), sentAt: Date.now(), replied: false, endedAt: null,
        toldNotStarted: false, toldSetupFailed: false, stopping: null,
      });
      this.events.onSent(id, chatId);
      this.schedule(chat, 250);
      if (this.stopOnArrival.delete(id)) this.stop([id]);
    } catch (error) {
      if (era !== this.era) return;
      const certain = classifySendFailure(error) !== "pending";
      // Nothing arrived, so there is nothing left to stop.
      if (this.stopOnArrival.delete(id) && certain) return this.events.onSettled(id, { kind: "stopped" });
      this.events.onSettled(id, { kind: "unsent", certain, reason: describeError(error).body });
    }
  }

  /**
   * Stops these requests: takes back each message that no run has read yet,
   * and cancels the runs that work on them and on nothing else. Each one is
   * settled once that is certain, as "stopped", "stop-failed" or, when its
   * answer had come already, "answered".
   */
  stop(ids: readonly string[]): void {
    const byChat = new Map<Chat, Ask[]>();
    for (const id of ids) {
      const chat = [...this.chats.values()].find((item) => item.asks.some((ask) => ask.id === id));
      const ask = chat?.asks.find((item) => item.id === id);
      if (!chat || !ask) {
        // Still on its way: stopped as soon as it is there.
        this.stopOnArrival.add(id);
        continue;
      }
      if (ask.stopping) continue;
      ask.stopping = { since: Date.now(), tookBack: null, error: null };
      byChat.set(chat, [...byChat.get(chat) ?? [], ask]);
    }
    for (const [chat, asks] of byChat) void this.takeBack(chat, asks);
  }

  receiveLiveEvent(event: LiveEvent): void {
    const { payload } = event;
    for (const chat of this.chats.values()) {
      const relevant = event.type === "activity.logged"
        ? payload.entityId === chat.id
        : (event.type === "heartbeat.run.queued" || event.type === "heartbeat.run.status") && payload.agentId === chat.agentId;
      if (relevant) this.schedule(chat, 60);
    }
  }

  /** Asks the server nothing until `resume()`, and then finds what came meanwhile. */
  pause(): void {
    this.paused = true;
    for (const chat of this.chats.values()) clearTimeout(chat.timer);
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    for (const chat of this.chats.values()) {
      chat.quietSince = null;
      this.schedule(chat, 0);
    }
  }

  /** Forgets every request. Nothing is stopped: runs already going go on. */
  clear(): void {
    this.era += 1;
    this.stopOnArrival.clear();
    for (const chat of this.chats.values()) clearTimeout(chat.timer);
    this.chats.clear();
  }

  private isWatched(chat: Chat): boolean {
    return this.chats.get(chat.id) === chat;
  }

  private isFenced(chat: Chat): boolean {
    return chat.fence !== null && Date.now() < chat.fence.until;
  }

  private schedule(chat: Chat, delay?: number) {
    clearTimeout(chat.timer);
    const newest = chat.asks[chat.asks.length - 1];
    if ((!newest && !this.isFenced(chat)) || this.paused) return;
    const waited = newest ? Date.now() - newest.sentAt : 0;
    const starting = chat.quietSince !== null && chat.asks.some((ask) => !ask.toldNotStarted);
    const ending = chat.asks.some((ask) => ask.endedAt !== null || ask.stopping);
    const pause = delay ?? (starting || ending ? 1_500
      // Only watching for a run that starts for something stopped.
      : !newest ? 3_000
        : this.hasLiveEvents() ? 12_000
          : waited < 60_000 ? 2_000 : waited < 10 * 60_000 ? 5_000 : 20_000);
    chat.timer = setTimeout(() => void this.read(chat), pause);
  }

  private async takeBack(chat: Chat, asks: readonly Ask[]) {
    const { era } = this;
    const fence = chat.fence && this.isFenced(chat) ? chat.fence
      : { asks: new Set<string>(), comments: new Set<string>(), cancelled: new Map(), shared: new Set<string>(), failed: new Map(), until: 0 };
    chat.fence = fence;
    fence.until = Date.now() + FENCE_MS;
    for (const ask of asks) {
      fence.asks.add(ask.id);
      fence.comments.add(ask.commentId);
    }
    await Promise.all(asks.map(async (ask) => {
      const stopping = ask.stopping!;
      try {
        stopping.tookBack = await this.gateway.takeBack(chat.id, ask.commentId);
      } catch (error) {
        stopping.tookBack = false;
        stopping.error = describeError(error).body;
      }
    }));
    if (era !== this.era || !this.isWatched(chat)) return;
    // Look at once rather than at the next turn.
    if (chat.reading) chat.readAgain = true;
    else this.schedule(chat, 0);
  }

  /** Whether a run works on this request, by the messages that started it or by what it was linked to. */
  private serves(chat: Chat, run: LiveRunForIssue, ask: Pick<Ask, "id" | "commentId">): boolean {
    return chat.asksByRun.get(run.id)?.has(ask.id) === true || runComments(run).has(ask.commentId);
  }

  /** Cancels each run that works only on stopped requests, including one the server started after the Stop. */
  private async cancelFenced(chat: Chat, live: readonly LiveRunForIssue[], history: () => Promise<RunForIssue[]>) {
    const fence = chat.fence!;
    for (const run of live) {
      if (fence.cancelled.has(run.id) || fence.failed.has(run.id)) continue;
      const own = runComments(run);
      if (!chat.asksByRun.get(run.id)?.size && ![...own].some((id) => id && fence.comments.has(id))) continue;
      // A live run names only the first message it took; its history names all of them.
      const row = (await history()).find((item) => item.runId === run.id);
      if (!this.isWatched(chat)) return;
      const all = row ? new Set([...own, ...runComments(row)]) : own;
      if (row) this.link(chat, run.id, all, 0);
      const linked = [...chat.asksByRun.get(run.id) ?? []];
      const comments = [...all].filter((id): id is string => Boolean(id));
      const served = new Set([...linked.filter((id) => fence.asks.has(id)), ...chat.asks.filter((ask) => fence.asks.has(ask.id) && comments.includes(ask.commentId)).map((ask) => ask.id)]);
      if (!served.size && !comments.some((id) => fence.comments.has(id))) continue;
      // Whatever else it was started for, somebody asked for that too.
      if (linked.some((id) => !fence.asks.has(id)) || comments.some((id) => !fence.comments.has(id))) {
        fence.shared.add(run.id);
        continue;
      }
      // It counts as stopped once it is no longer among the live runs.
      fence.cancelled.set(run.id, served);
      try {
        await this.gateway.cancelRun(run.id);
      } catch (error) {
        fence.cancelled.delete(run.id);
        fence.failed.set(run.id, describeError(error).body);
      }
    }
  }

  /** What became of a request that is being stopped; null while that is not certain yet. */
  private whileStopping(chat: Chat, ask: Ask, live: readonly LiveRunForIssue[]): AskOutcome | null {
    const stopping = ask.stopping!;
    if (stopping.tookBack === null) return null;
    if (ask.replied) return { kind: "answered" };
    const fence = chat.fence!;
    const own = live.filter((run) => this.serves(chat, run, ask));
    const failed = own.find((run) => fence.failed.has(run.id));
    if (failed) return { kind: "stop-failed", reason: fence.failed.get(failed.id) ?? null, shared: false };
    if (own.some((run) => fence.shared.has(run.id))) return { kind: "stop-failed", reason: null, shared: true };
    if (own.length) {
      return Date.now() - stopping.since > STOP_CONFIRM_MS ? { kind: "stop-failed", reason: STOP_TIMEOUT, shared: false } : null;
    }
    if (stopping.tookBack || [...fence.cancelled.values()].some((asks) => asks.has(ask.id))) return { kind: "stopped" };
    if (stopping.error) return { kind: "stop-failed", reason: stopping.error, shared: false };
    // Read, and no run is on it now: it ended just before. Its answer may still be on its way.
    return Date.now() - stopping.since < REPLY_LAG_MS ? null : { kind: "stopped" };
  }

  private async read(chat: Chat) {
    if (chat.reading) {
      chat.readAgain = true;
      return;
    }
    chat.reading = true;
    try {
      await this.examine(chat);
    } catch {
      // The server is briefly away; the next look finds the same facts.
    }
    chat.reading = false;
    if (!this.isWatched(chat)) return;
    const again = chat.readAgain;
    chat.readAgain = false;
    if (!chat.asks.length && !this.isFenced(chat)) {
      clearTimeout(chat.timer);
      this.chats.delete(chat.id);
    } else this.schedule(chat, again ? 60 : undefined);
  }

  private async examine(chat: Chat) {
    if (!chat.asks.length && !this.isFenced(chat)) return;
    // Runs first: a reply that is older than the end of its run is then never missed.
    const live = (await this.gateway.liveRuns(chat.id)).filter((run) => run.agentId === chat.agentId);
    if (!this.isWatched(chat)) return;
    chat.quietSince = live.length ? null : chat.quietSince ?? Date.now();
    for (const run of live) {
      const asks = this.link(chat, run.id, runComments(run), time(run.createdAt));
      if (asks.length) this.events.onRun(asks, run);
    }
    let recent: Promise<RunForIssue[]> | null = null;
    const history = () => recent ??= this.gateway.recentRuns(chat.id);
    if (this.isFenced(chat)) await this.cancelFenced(chat, live, history);

    const [oldest] = chat.asks;
    if (!oldest || !this.isWatched(chat)) return;
    const comments = await this.gateway.commentsAfter(chat.id, oldest.commentId);
    if (!this.isWatched(chat)) return;

    const replies = comments.filter((comment) =>
      comment.authorAgentId === chat.agentId && comment.origin !== "fast_response" && !comment.deletedAt && comment.body.trim());
    for (const comment of replies) {
      if (chat.delivered.has(comment.id)) continue;
      const owners = await this.ownersOf(chat, comment, history);
      if (!this.isWatched(chat)) return;
      chat.delivered.set(comment.id, owners.length > 0);
      if (!owners.length) continue;
      for (const ask of chat.asks) if (owners.includes(ask.id)) ask.replied = true;
      this.events.onReply(owners, { id: comment.id, chatId: chat.id, body: comment.body });
    }

    for (const ask of [...chat.asks]) {
      if (ask.stopping) {
        const outcome = this.whileStopping(chat, ask, live);
        if (outcome) {
          chat.asks = chat.asks.filter((item) => item !== ask);
          this.events.onSettled(ask.id, outcome);
        }
        continue;
      }
      const own = live.filter((run) => chat.asksByRun.get(run.id)?.has(ask.id));
      if (own.length) ask.endedAt = null;
      if (own.some((run) => run.status !== "queued")) continue;
      const outcome = own.length ? this.whileQueued(ask, own, live) : await this.verdict(chat, ask, replies, history);
      if (!this.isWatched(chat)) return;
      if (outcome) {
        chat.asks = chat.asks.filter((item) => item !== ask);
        this.events.onSettled(ask.id, outcome);
      }
    }
  }

  /** Says why a request whose run waits in the queue gets no answer yet; gives up on it in the end. */
  private whileQueued(ask: Ask, own: readonly LiveRunForIssue[], live: readonly LiveRunForIssue[]): AskOutcome | null {
    if (Date.now() - ask.sentAt > GIVE_UP_MS) return { kind: ask.replied ? "answered" : "lost" };
    // Busy with an earlier message here; this one is simply next.
    if (ask.replied || live.some((run) => run.status !== "queued")) return null;
    if (own.some((run) => run.execution?.cause === "agent_setup_failed")) {
      ask.toldNotStarted = true;
      if (!ask.toldSetupFailed) this.events.onSetupFailed(ask.id);
      ask.toldSetupFailed = true;
    } else this.tellNotStarted(ask, Math.max(ask.sentAt, ...own.map((run) => time(run.createdAt))));
    return null;
  }

  private tellNotStarted(ask: Ask, since = ask.sentAt) {
    if (ask.toldNotStarted || Date.now() - since < NOT_STARTED_MS) return;
    ask.toldNotStarted = true;
    this.events.onNotStarted(ask.id);
  }

  /** What became of a request that no active run is working on; null while that is still open. */
  private async verdict(chat: Chat, ask: Ask, replies: readonly IssueComment[], history: () => Promise<RunForIssue[]>): Promise<AskOutcome | null> {
    if (ask.replied) return { kind: "answered" };
    const run = (await history())
      .filter((row) => runComments(row).has(ask.commentId))
      .sort((a, b) => time(b.createdAt) - time(a.createdAt))[0];
    if (run && (FAILED.has(run.status) || run.status === "succeeded")) {
      if (time(run.scheduledRetryAt) > Date.now()) return null;
      const refused = run.status === "failed" ? refusedSignIn(run) : null;
      if (refused) return { kind: "sign-in", tool: refused.tool };
      if (run.status !== "succeeded") return { kind: "failed", reason: runFailureSummaryLine(run) ?? RUN_END_COPY[run.status] ?? null };
      ask.endedAt ??= Date.now();
      if (Date.now() - ask.endedAt < REPLY_LAG_MS) return null;
      return { kind: await this.gateway.hasOpenQuestion(chat.id, ask.postedAt) ? "needs-answer" : "no-reply" };
    }

    const now = Date.now();
    if (now - ask.sentAt > GIVE_UP_MS) return { kind: "lost" };
    if (run || chat.quietSince === null || now - Math.max(chat.quietSince, ask.sentAt) < QUIET_MS) return null;
    // A message can join a run that was already going; the run's answer then covers it.
    const covering = replies.filter((reply) => time(reply.createdAt) > ask.postedAt).pop();
    if (covering) {
      if (!chat.delivered.get(covering.id)) this.events.onReply([ask.id], { id: covering.id, chatId: chat.id, body: covering.body });
      return { kind: "answered" };
    }
    this.tellNotStarted(ask);
    return null;
  }

  private async ownersOf(chat: Chat, comment: IssueComment, history: () => Promise<RunForIssue[]>): Promise<string[]> {
    const runId = comment.createdByRunId ?? comment.derivedCreatedByRunId;
    if (runId) {
      const known = chat.asksByRun.get(runId);
      if (known?.size) return [...known];
      const run = (await history()).find((row) => row.runId === runId);
      if (run) return this.link(chat, runId, runComments(run), 0);
    }
    const waiting = chat.asks.find((ask) => !ask.replied && ask.postedAt <= time(comment.createdAt));
    return waiting ? [waiting.id] : [];
  }

  /** Remembers which requests a run is answering, by the messages that started it or by its start time. */
  private link(chat: Chat, runId: string, commentIds: ReadonlySet<string | null | undefined>, createdAt: number): string[] {
    const linked = chat.asksByRun.get(runId) ?? new Set<string>();
    for (const ask of chat.asks) if (commentIds.has(ask.commentId)) linked.add(ask.id);
    if (!linked.size && createdAt) {
      const taken = new Set([...chat.asksByRun.values()].flatMap((ids) => [...ids]));
      // A run that starts after a Stop is not taken for the stopped request by its time alone.
      for (const ask of chat.asks) if (ask.postedAt <= createdAt && !taken.has(ask.id) && !ask.stopping) linked.add(ask.id);
    }
    if (linked.size) chat.asksByRun.set(runId, linked);
    return [...linked];
  }
}
