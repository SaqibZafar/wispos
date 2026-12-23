import { runFailureSummaryLine, type IssueComment, type LiveEvent } from "@paperclipai/shared";
import type { RunForIssue } from "@/api/activity";
import { describeError } from "@/api/errors";
import type { LiveRunForIssue } from "@/api/heartbeats";
import { classifySendFailure } from "@/lib/pending-send";
import { createUuid } from "@/lib/uuid";
import { RUN_END_COPY } from "../copy";

export interface AskTarget {
  companyId: string;
  agentId: string;
}

export interface AgentReply {
  id: string;
  body: string;
}

export type AskOutcome =
  | { kind: "answered" }
  /** `certain: false`: it may have arrived all the same, so it must not simply be sent again. */
  | { kind: "unsent"; certain: boolean; reason: string }
  | { kind: "failed"; reason: string | null }
  | { kind: "needs-answer" }
  | { kind: "no-reply" }
  /** Too long ago to keep looking; the chat still shows an answer. */
  | { kind: "lost" };

export interface AgentChatEvents {
  onSent: (askId: string, chatId: string) => void;
  /** A run is working on these requests; its transcript is the reply being written. */
  onRun: (askIds: readonly string[], run: LiveRunForIssue) => void;
  onReply: (askIds: readonly string[], reply: AgentReply) => void;
  /** The message is saved, but nothing has picked it up. It is still being watched. */
  onNotStarted: (askId: string) => void;
  onSettled: (askId: string, outcome: AskOutcome) => void;
}

/** The chat endpoints this needs, so its bookkeeping can be tested without them. */
export interface ChatGateway {
  send: (target: AskTarget, body: string, requestId: string) => Promise<{ chatId: string; comment: Pick<IssueComment, "id" | "createdAt"> }>;
  liveRuns: (chatId: string) => Promise<LiveRunForIssue[]>;
  recentRuns: (chatId: string) => Promise<RunForIssue[]>;
  commentsAfter: (chatId: string, commentId: string) => Promise<IssueComment[]>;
  hasOpenQuestion: (chatId: string) => Promise<boolean>;
}

interface Ask {
  id: string;
  commentId: string;
  /** Server time of the message; runs and replies are compared with it. */
  postedAt: number;
  sentAt: number;
  replied: boolean;
  toldNotStarted: boolean;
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
}

const SEND_RETRY_MS = 800;
/** One run ends and the next is queued in separate steps; a verdict waits this long for the second. */
const QUIET_MS = 5_000;
const NOT_STARTED_MS = 9_000;
const GIVE_UP_MS = 3 * 60 * 60_000;
const FAILED = new Set(["failed", "timed_out", "cancelled", "interrupted"]);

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
    const attempt = () => this.gateway.send(target, body, requestId);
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
          quietSince: null, reading: false, readAgain: false, timer: undefined,
        };
        this.chats.set(chatId, chat);
      }
      chat.asks.push({ id, commentId: comment.id, postedAt: time(comment.createdAt), sentAt: Date.now(), replied: false, toldNotStarted: false });
      this.events.onSent(id, chatId);
      this.schedule(chat, 250);
    } catch (error) {
      if (era !== this.era) return;
      this.events.onSettled(id, { kind: "unsent", certain: classifySendFailure(error) !== "pending", reason: describeError(error).body });
    }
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

  /** Forgets every request. */
  clear(): void {
    this.era += 1;
    for (const chat of this.chats.values()) clearTimeout(chat.timer);
    this.chats.clear();
  }

  private isWatched(chat: Chat): boolean {
    return this.chats.get(chat.id) === chat;
  }

  private schedule(chat: Chat, delay?: number) {
    clearTimeout(chat.timer);
    const newest = chat.asks[chat.asks.length - 1];
    if (!newest || this.paused) return;
    const waited = Date.now() - newest.sentAt;
    const starting = chat.quietSince !== null && chat.asks.some((ask) => !ask.toldNotStarted);
    const pause = delay ?? (starting ? 1_500
      : this.hasLiveEvents() ? 12_000
        : waited < 60_000 ? 2_000 : waited < 10 * 60_000 ? 5_000 : 20_000);
    chat.timer = setTimeout(() => void this.read(chat), pause);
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
    if (!chat.asks.length) {
      clearTimeout(chat.timer);
      this.chats.delete(chat.id);
    } else this.schedule(chat, again ? 60 : undefined);
  }

  private async examine(chat: Chat) {
    const [oldest] = chat.asks;
    if (!oldest) return;
    // Runs first: one that is gone by now has already written its reply.
    const live = (await this.gateway.liveRuns(chat.id)).filter((run) => run.agentId === chat.agentId);
    const comments = await this.gateway.commentsAfter(chat.id, oldest.commentId);
    if (!this.isWatched(chat)) return;
    let recent: Promise<RunForIssue[]> | null = null;
    const history = () => recent ??= this.gateway.recentRuns(chat.id);
    chat.quietSince = live.length ? null : chat.quietSince ?? Date.now();

    for (const run of live) {
      const asks = this.link(chat, run.id, runComments(run), time(run.createdAt));
      if (asks.length) this.events.onRun(asks, run);
    }

    const replies = comments.filter((comment) =>
      comment.authorAgentId === chat.agentId && comment.origin !== "fast_response" && !comment.deletedAt && comment.body.trim());
    for (const comment of replies) {
      if (chat.delivered.has(comment.id)) continue;
      const owners = await this.ownersOf(chat, comment, history);
      if (!this.isWatched(chat)) return;
      chat.delivered.set(comment.id, owners.length > 0);
      if (!owners.length) continue;
      for (const ask of chat.asks) if (owners.includes(ask.id)) ask.replied = true;
      this.events.onReply(owners, { id: comment.id, body: comment.body });
    }

    for (const ask of [...chat.asks]) {
      if (live.some((run) => chat.asksByRun.get(run.id)?.has(ask.id))) continue;
      const outcome = await this.verdict(chat, ask, replies, history);
      if (!this.isWatched(chat)) return;
      if (outcome) {
        chat.asks = chat.asks.filter((item) => item !== ask);
        this.events.onSettled(ask.id, outcome);
      }
    }
  }

  /** What became of a request that no active run is working on; null while that is still open. */
  private async verdict(chat: Chat, ask: Ask, replies: readonly IssueComment[], history: () => Promise<RunForIssue[]>): Promise<AskOutcome | null> {
    if (ask.replied) return { kind: "answered" };
    const run = (await history())
      .filter((row) => runComments(row).has(ask.commentId))
      .sort((a, b) => time(b.createdAt) - time(a.createdAt))[0];
    if (run && (FAILED.has(run.status) || run.status === "succeeded")) {
      if (time(run.scheduledRetryAt) > Date.now()) return null;
      if (run.status !== "succeeded") return { kind: "failed", reason: runFailureSummaryLine(run) ?? RUN_END_COPY[run.status] ?? null };
      return { kind: await this.gateway.hasOpenQuestion(chat.id) ? "needs-answer" : "no-reply" };
    }

    const now = Date.now();
    if (now - ask.sentAt > GIVE_UP_MS) return { kind: "lost" };
    if (run || chat.quietSince === null || now - Math.max(chat.quietSince, ask.sentAt) < QUIET_MS) return null;
    // A message can join a run that was already going; the run's answer then covers it.
    const covering = replies.filter((reply) => time(reply.createdAt) > ask.postedAt).pop();
    if (covering) {
      if (!chat.delivered.get(covering.id)) this.events.onReply([ask.id], { id: covering.id, body: covering.body });
      return { kind: "answered" };
    }
    if (!ask.toldNotStarted && now - ask.sentAt >= NOT_STARTED_MS) {
      ask.toldNotStarted = true;
      this.events.onNotStarted(ask.id);
    }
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
      for (const ask of chat.asks) if (ask.postedAt <= createdAt && !taken.has(ask.id)) linked.add(ask.id);
    }
    if (linked.size) chat.asksByRun.set(runId, linked);
    return [...linked];
  }
}
