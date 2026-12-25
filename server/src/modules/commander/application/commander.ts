import { z } from "zod";
import {
  isCommanderExchangeOver,
  type AskCommander,
  type CommanderConfirmation,
  type CommanderConversation,
  type CommanderDecision,
  type CommanderEngine,
  type CommanderEvent,
  type CommanderExchange,
  type CommanderFailure,
  type CommanderFile,
  type CommanderFileId,
  type CommanderPersona,
  type CommanderSettings,
  type CommanderState,
  type CommanderStep,
  type DecideCommanderConfirmations,
  type UpdateCommanderSettings,
} from "@paperclipai/shared";
import { needsClearWord } from "../domain/action-policy.js";
import { actionStatement, confirmationOutcome, messageFrame, serverReport, systemPrompt, type ActionResult } from "../domain/frame.js";
import { agrees, isNotForMe, mayBeNotForMe, NOT_FOR_ME } from "../domain/overheard.js";
import {
  EngineFailure,
  ToolProblem,
  type CommanderFileStore,
  type CommanderSettingsStore,
  type CommanderTool,
  type ConversationLog,
  type Engine,
  type EngineListener,
  type EngineOutcome,
  type EngineSession,
  type OperatorApi,
  type PlannedAction,
  type Situation,
  type ToolContext,
} from "./ports.js";

export const COMMANDER_LIMITS = {
  waiting: 5,
  history: 12,
  /** A longer conversation is slow and dear, so the next question starts a new session. */
  contextTokens: 60_000,
  idleMs: 30 * 60_000,
  aliveMs: 15_000,
  silenceMs: 120_000,
  killMs: 5_000,
  closingMs: 10_000,
  situationMs: 1_500,
  /** The CLI gives up on a tool after 60 s and the model then calls it again. */
  toolMs: 45_000,
  toolResultChars: 24_000,
  /** How long a page that lost the connection can still learn that words were not for the commander. */
  overheardMs: 60_000,
} as const;

export class CommanderNotFound extends Error {
  constructor() {
    super("There is no such exchange.");
  }
}
export class CommanderBusy extends Error {
  constructor() {
    super(`${COMMANDER_LIMITS.waiting} questions are already waiting. Wait for an answer, or stop one.`);
  }
}
export class CommanderConflict extends Error {}
export class CommanderClosed extends Error {
  constructor() {
    super("WispOS is stopping.");
  }
}
class ToolTimeout extends Error {}

export interface CommanderPorts {
  engines: Engine[];
  files: CommanderFileStore;
  settings: CommanderSettingsStore;
  log: ConversationLog;
  /** The operator's API in the name of each persona. */
  api: Record<CommanderPersona, OperatorApi>;
  tools: CommanderTool[];
  situation: Situation;
  /** The engine's working folder, empty. */
  folder: string;
  /** Where the engine finds the tools. */
  toolsUrl: string;
  now: () => Date;
  newId: () => string;
  newToken: () => string;
  /** It changed one of its files itself, which the activity shows like any other change. */
  logOwnChange: (persona: CommanderPersona, file: CommanderFile) => Promise<void>;
  warn: (details: Record<string, unknown>, message: string) => void;
}

interface SessionKey {
  engine: CommanderEngine;
  level: CommanderSettings["level"];
  persona: CommanderPersona;
  soul: string;
  agents: string;
  memory: string;
}

interface Session {
  handle: EngineSession;
  key: SessionKey;
  /** The situation this session heard last. */
  heard: string | null;
  /** It has been told what was said before it. */
  introduced: boolean;
  contextTokens: number;
}

interface Follower {
  event(event: CommanderEvent): void;
  end(): void;
}

interface Live {
  exchange: CommanderExchange;
  engine: CommanderEngine;
  path: string | null;
  /** For the report after a decision. */
  carriedOut: ActionResult[];
  /** What the model hears about earlier confirmations, fixed with the first message so that a repeat says the same. */
  outcomes: string[] | null;
  /**
   * For words heard without the name: what the model has written, until that shows whether they were meant for the
   * commander. So long nobody sees it, nothing is written down and nothing lapses. Null for everything else.
   */
  doubt: string | null;
  /** Its tools may change something. Words heard without the name are not enough, unless they are a yes to what it asked. */
  mayChange: boolean;
  followers: Set<Follower>;
  stopRequested: boolean;
  silenced: boolean;
  /** Text, a step or a confirmation appeared: from then on it is never sent again. */
  produced: boolean;
  /** A new text block begins a paragraph. */
  paragraph: boolean;
  /** Lines of the log that are not on the disk yet. */
  unwritten: number;
  sending: Session | null;
  silenceTimer?: ReturnType<typeof setTimeout>;
  killTimer?: ReturnType<typeof setTimeout>;
  ended: Promise<void>;
  end(): void;
}

interface Pending {
  confirmation: CommanderConfirmation;
  live: Live;
  requests: PlannedAction["requests"];
}

const PLANNED_NOTE = "Nothing has happened yet: WispOS has put this before the operator. End your answer now with one short question that names what will happen. Do not call the tool again and do not look for another way.";
const UNCLEAR_NOTE = `Nothing was changed, because these words were heard without your name. If they were meant for you, end your answer with one short question that names what you would do, and do it once the operator says yes. If they were not, answer with exactly ${NOT_FOR_ME} and nothing else.`;

const isOver = (exchange: CommanderExchange) => isCommanderExchangeOver(exchange.status);
const snapshot = (exchange: CommanderExchange): CommanderExchange => structuredClone(exchange);
const soulOf = (persona: CommanderPersona): CommanderFileId => `soul-${persona}`;
const isWebSearch = (name: string) => /web.?search/i.test(name);

function within<T>(ms: number, work: Promise<T>, onTimeout: () => T | never): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => {
      try {
        resolve(onTimeout());
      } catch (error) {
        reject(error);
      }
    }, ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

function compactResult(value: unknown): string {
  const text = JSON.stringify(value === undefined ? null : value) ?? "null";
  if (text.length <= COMMANDER_LIMITS.toolResultChars) return text;
  return `${text.slice(0, COMMANDER_LIMITS.toolResultChars)}\n[Cut here: the result was longer than ${COMMANDER_LIMITS.toolResultChars.toLocaleString("en")} characters. Ask for less, such as one organization or fewer items.]`;
}

function problemText(body: unknown, status: number): string {
  const error = body && typeof body === "object" ? (body as Record<string, unknown>).error : null;
  return typeof error === "string" && error.trim() ? error.trim() : `WispOS answered with status ${status}.`;
}

/**
 * Wisp or Ultron: one per server, above every company. It keeps one engine
 * process alive, answers one question at a time and carries out what the
 * operator agreed to. How it works: doc/commander.md.
 */
export class Commander {
  private readonly live = new Map<string, Live>();
  private readonly queue: Live[] = [];
  private running: Live | null = null;
  private readonly pending = new Map<string, Pending>();
  /** Decisions being carried out, by their id. */
  private readonly deciding = new Map<string, Promise<CommanderDecision>>();
  /** What became of confirmations, for the next message to the model. */
  private readonly unheard: string[] = [];
  private session: Session | null = null;
  /** The secret of the session that is open or opening. */
  private token: string | null = null;
  /** A fresh start was asked for, so the session that knows the old talk goes. */
  private stale = false;
  private sessionWork: Promise<unknown> = Promise.resolve();
  private idleTimer?: ReturnType<typeof setTimeout>;
  private readonly companyNames = new Map<string, string>();
  /** Its last answer, which a yes may answer. */
  private said = "";
  private closed = false;

  constructor(private readonly ports: CommanderPorts) {}

  // ---------------------------------------------------------------- state

  async state(): Promise<CommanderState> {
    return {
      unavailable: null,
      settings: await this.ports.settings.read(),
      engines: this.ports.engines.map((engine) => ({ engine: engine.id, name: engine.name, installed: engine.installed(), models: engine.models })),
      open: [...this.live.values()].filter((live) => !isOver(live.exchange)).map((live) => live.exchange.id),
      confirmations: [...this.pending.values()].map((pending) => ({ ...pending.confirmation })),
    };
  }

  /** The page is open: start the engine now, so that the first answer does not wait for it. */
  prepare(persona: CommanderPersona): void {
    if (this.closed || this.running || this.queue.length) return;
    this.restartIdle();
    void this.serially(() => this.sessionFor(persona, false)).catch((error) => {
      if (!(error instanceof EngineFailure)) this.ports.warn({ err: error }, "The commander could not prepare its engine");
    });
  }

  async updateSettings(change: UpdateCommanderSettings): Promise<CommanderSettings> {
    const current = await this.ports.settings.read();
    const next: CommanderSettings = { engine: change.engine ?? current.engine, level: change.level ?? current.level };
    await this.ports.settings.write(next);
    return next;
  }

  // ---------------------------------------------------------------- files

  readFiles() {
    return this.ports.files.readAll();
  }
  writeFile(id: CommanderFileId, content: string, baseHash: string) {
    return this.ports.files.write(id, content, baseHash, "editor");
  }
  fileVersions(id: CommanderFileId) {
    return this.ports.files.versions(id);
  }
  readFileVersion(id: CommanderFileId, version: string) {
    return this.ports.files.readVersion(id, version);
  }
  async restoreFile(id: CommanderFileId, version: string, baseHash: string): Promise<CommanderFile> {
    const content = await this.ports.files.readVersion(id, version);
    if (content === null) throw new CommanderNotFound();
    return this.ports.files.write(id, content, baseHash, "restored");
  }

  // ---------------------------------------------------------------- the conversation

  async conversation(options: { before?: string; limit: number }): Promise<CommanderConversation> {
    const page = await this.ports.log.page(options);
    return { exchanges: page.exchanges.map((exchange) => this.current(exchange)), more: page.more };
  }

  /** The history stays; no session hears of it any more. */
  async startFresh(): Promise<void> {
    await this.ports.log.startFresh();
    this.stale = true;
  }

  /** With an id that is known already it answers with that exchange, so a repeat after a broken connection asks nothing twice. */
  async ask(input: AskCommander): Promise<CommanderExchange> {
    const logged = this.live.has(input.id) ? null : await this.ports.log.find(input.id);
    // Only now, since the same question may have arrived twice at the same moment.
    const live = this.live.get(input.id);
    if (live) return snapshot(live.exchange);
    if (logged) return logged;
    if (this.closed) throw new CommanderClosed();
    if (this.queue.length >= COMMANDER_LIMITS.waiting) throw new CommanderBusy();
    if (input.named) this.lapse();
    const mayChange = input.named || agrees(this.said, input.text);
    return snapshot(this.enqueue(input, { question: input.text, doubtful: !input.named, mayChange, carriedOut: [] }).exchange);
  }

  /** Resolves with the exchange as it ended. */
  async stop(id: string): Promise<CommanderExchange> {
    const live = this.live.get(id);
    if (!live) {
      const logged = await this.ports.log.find(id);
      if (!logged) throw new CommanderNotFound();
      return logged;
    }
    if (isOver(live.exchange)) return snapshot(live.exchange);
    live.stopRequested = true;
    const waiting = this.queue.indexOf(live);
    if (waiting >= 0) {
      this.queue.splice(waiting, 1);
      await this.finish(live, { kind: "interrupted", failure: null, contextTokens: 0 });
    } else this.interrupt(live);
    await live.ended;
    return snapshot(live.exchange);
  }

  /**
   * Reports an exchange: first all of it, then each event, then all of it as
   * it ended. One that is over gives the first line only. Leaving changes
   * nothing about the answer.
   */
  async follow(id: string, onEvent: (event: CommanderEvent) => void): Promise<{ ended: Promise<void>; leave(): void }> {
    const live = this.live.get(id);
    if (!live || isOver(live.exchange)) {
      const exchange = live ? snapshot(live.exchange) : await this.ports.log.find(id);
      if (!exchange) throw new CommanderNotFound();
      onEvent({ type: "exchange", exchange });
      return { ended: Promise.resolve(), leave: () => undefined };
    }
    onEvent({ type: "exchange", exchange: snapshot(live.exchange) });
    let resolve!: () => void;
    const ended = new Promise<void>((done) => { resolve = done; });
    const alive = setInterval(() => onEvent({ type: "alive" }), COMMANDER_LIMITS.aliveMs);
    const follower: Follower = { event: onEvent, end: () => { clearInterval(alive); resolve(); } };
    live.followers.add(follower);
    return { ended, leave: () => { live.followers.delete(follower); follower.end(); } };
  }

  /** A repeat with the same id gets the same report, and nothing is carried out twice. */
  decide(input: DecideCommanderConfirmations): Promise<CommanderDecision> {
    const already = this.deciding.get(input.id);
    if (already) return already;
    const decision = this.settleDecision(input).finally(() => this.deciding.delete(input.id));
    this.deciding.set(input.id, decision);
    return decision;
  }

  private async settleDecision(input: DecideCommanderConfirmations): Promise<CommanderDecision> {
    const live = this.live.get(input.id);
    const known = live ? snapshot(live.exchange) : await this.ports.log.find(input.id);
    if (known) return { exchange: known };
    const wanted = new Set(input.confirmationIds);
    const entries = [...this.pending.values()].filter((pending) => wanted.has(pending.confirmation.id));
    if (entries.length !== wanted.size) throw new CommanderConflict("These actions no longer wait for an answer.");
    if (this.closed) throw new CommanderClosed();
    if (input.agreed && this.queue.length >= COMMANDER_LIMITS.waiting) throw new CommanderBusy();
    this.settle(entries, input.agreed ? "agreed" : "refused");
    if (!input.agreed) return { exchange: null };
    const results = await this.carryOut(entries, this.ports.api[input.persona]);
    return { exchange: snapshot(this.enqueue(input, { question: null, doubtful: false, mayChange: true, carriedOut: results }).exchange) };
  }

  // ---------------------------------------------------------------- tools

  /** The secret the engine's tool calls must carry, or null while no session is open. */
  currentToken(): string | null {
    return this.token;
  }

  tools(): readonly CommanderTool[] {
    return this.ports.tools;
  }

  /** A tool call of the engine, for the exchange that is being answered. */
  async callTool(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    const problem = (text: string) => ({ text, isError: true });
    const live = this.running?.sending && !isOver(this.running.exchange) ? this.running : null;
    if (!live) return problem("No question is being answered right now, so nothing was done.");
    const tool = this.ports.tools.find((candidate) => candidate.name === name);
    if (!tool) return problem(`There is no tool named ${name}.`);
    const step: CommanderStep = {
      id: this.ports.newId(), label: this.labelOf(tool, args), status: "running", looksUp: tool.looksUp?.(args) ?? tool.readOnly,
    };
    this.addStep(live, step);
    const planned: string[] = [];
    const persona = live.exchange.persona;
    const context: ToolContext = {
      persona,
      api: this.apiFor(live),
      files: this.filesFor(live),
      log: this.ports.log,
      plan: (action) => {
        if (isOver(live.exchange)) return;
        this.meant(live);
        const confirmation: CommanderConfirmation = {
          id: this.ports.newId(), action: action.action, detail: action.detail, dangerous: action.dangerous, decision: null,
        };
        live.exchange.confirmations.push(confirmation);
        this.pending.set(confirmation.id, { confirmation, live, requests: action.requests });
        planned.push(confirmation.action);
        this.emit(live, { type: "confirmation", confirmation: { ...confirmation } });
      },
      show: (path) => {
        if (isOver(live.exchange)) return;
        this.meant(live);
        this.emit(live, { type: "show", path });
      },
    };
    try {
      const result = await within(COMMANDER_LIMITS.toolMs, (async () => tool.run(tool.schema.parse(args), context))(), () => {
        throw new ToolTimeout();
      });
      this.setStep(live, step, "done");
      return { text: compactResult(planned.length ? { waitingForOperator: planned, note: PLANNED_NOTE, result } : result), isError: false };
    } catch (error) {
      this.setStep(live, step, "failed");
      if (error instanceof ToolProblem) return problem(error.message);
      if (error instanceof z.ZodError) {
        return problem(`The arguments do not fit, so nothing was done: ${error.issues.slice(0, 8).map((issue) => `${issue.path.join(".") || "arguments"}: ${issue.message}`).join("; ")}`);
      }
      if (error instanceof ToolTimeout) return problem("This took longer than 45 seconds and may still finish. Look before you try it again.");
      this.ports.warn({ err: error, tool: name }, "A tool of the commander failed");
      return problem("That did not work.");
    }
  }

  // ---------------------------------------------------------------- closing

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.idleTimer);
    // What the operator agreed to is carried out to its end, and its report then waits in the queue.
    await within<unknown>(COMMANDER_LIMITS.closingMs, Promise.allSettled([...this.deciding.values()]), () => undefined);
    for (const live of this.queue.splice(0)) await this.finish(live, this.cutOff(live));
    const running = this.running;
    await this.serially(() => this.closeSession());
    await running?.ended;
  }

  // ---------------------------------------------------------------- inside

  private current(exchange: CommanderExchange): CommanderExchange {
    const live = this.live.get(exchange.id);
    return live ? snapshot(live.exchange) : exchange;
  }

  private enqueue(
    { id, persona, companyId, path }: Pick<AskCommander, "id" | "persona" | "companyId" | "path">,
    { question, doubtful, mayChange, carriedOut }: { question: string | null; doubtful: boolean; mayChange: boolean; carriedOut: ActionResult[] },
  ): Live {
    let end!: () => void;
    const ended = new Promise<void>((resolve) => { end = resolve; });
    const live: Live = {
      exchange: {
        id, persona, question, answer: "", status: "waiting", confirmations: [], failure: null, companyId,
        startedAt: this.ports.now().toISOString(), finishedAt: null,
        steps: carriedOut.filter((result) => result.outcome !== "skipped").map((result) => ({
          id: this.ports.newId(), label: actionStatement(result.action), status: result.outcome === "done" ? "done" : "failed",
        })),
      },
      engine: this.session?.key.engine ?? "claude",
      path, carriedOut, outcomes: null, doubt: doubtful ? "" : null, mayChange, followers: new Set(), stopRequested: false, silenced: false, produced: false,
      unwritten: 0, paragraph: false, sending: null, ended, end,
    };
    this.live.set(id, live);
    this.queue.push(live);
    void this.record(live);
    this.pump();
    return live;
  }

  private pump(): void {
    if (this.running || this.closed) return;
    const next = this.queue.shift();
    if (!next) return;
    this.running = next;
    next.exchange.status = "working";
    void this.answer(next).finally(() => {
      this.running = null;
      this.pump();
    });
  }

  private async answer(live: Live): Promise<void> {
    this.restartIdle();
    let outcome: EngineOutcome;
    try {
      live.engine = (await this.ports.settings.read()).engine;
      outcome = await this.attempt(live, false);
      // A process that died before it said or did anything is replaced once, unnoticed.
      if (this.mayRepeat(live, outcome)) outcome = await this.attempt(live, true);
    } catch (error) {
      if (!(error instanceof EngineFailure)) this.ports.warn({ err: error }, "The commander could not answer");
      outcome = { kind: "failed", failure: error instanceof EngineFailure ? error.failure : this.failure(live, "That did not work."), contextTokens: 0 };
    }
    await this.finish(live, outcome);
    this.restartIdle();
  }

  private mayRepeat(live: Live, outcome: EngineOutcome): boolean {
    return !this.closed && outcome.kind === "failed" && outcome.failure?.code === "interrupted"
      && !live.stopRequested && !live.silenced && !live.produced;
  }

  private async attempt(live: Live, renew: boolean): Promise<EngineOutcome> {
    const session = await this.serially(() => this.sessionFor(live.exchange.persona, renew));
    const stopped: EngineOutcome = { kind: "interrupted", failure: null, contextTokens: session.contextTokens };
    if (live.stopRequested) return stopped;
    const message = await this.compose(live, session);
    if (live.stopRequested) return stopped;
    if (this.closed) return this.cutOff(live);
    live.sending = session;
    this.touch(live);
    try {
      const outcome = await session.handle.send(message, this.listenerFor(live));
      session.contextTokens = outcome.contextTokens;
      return outcome;
    } finally {
      live.sending = null;
      clearTimeout(live.silenceTimer);
      clearTimeout(live.killTimer);
      live.killTimer = undefined;
    }
  }

  private listenerFor(live: Live): EngineListener {
    const exchange = live.exchange;
    return {
      text: (delta) => {
        if (!delta) return;
        this.touch(live);
        live.produced = true;
        if (live.doubt === null) return this.write(live, delta);
        live.doubt += delta;
        if (!mayBeNotForMe(live.doubt)) this.meant(live);
      },
      paragraph: () => {
        this.touch(live);
        live.paragraph = true;
      },
      toolStarted: (id, name) => {
        const looksUp = isWebSearch(name);
        this.addStep(live, { id, label: looksUp ? "Searching the web" : `Using ${name}`, status: "running", looksUp });
      },
      toolFinished: (id, ok) => {
        const step = exchange.steps.find((candidate) => candidate.id === id);
        if (step) this.setStep(live, step, ok ? "done" : "failed");
      },
    };
  }

  private write(live: Live, delta: string): void {
    const exchange = live.exchange;
    const text = live.paragraph && exchange.answer.trim() && !exchange.answer.endsWith("\n\n") ? `\n\n${delta}` : delta;
    live.paragraph = false;
    exchange.answer += text;
    this.emit(live, { type: "text", text });
  }

  /** The words were for the commander after all, so from here on they are a question like any other. */
  private meant(live: Live): void {
    const held = live.doubt;
    if (held === null) return;
    live.doubt = null;
    this.lapse();
    void this.record(live);
    if (held) this.write(live, held);
  }

  private async compose(live: Live, session: Session): Promise<string> {
    const exchange = live.exchange;
    const api = this.ports.api[exchange.persona];
    const history = session.introduced ? [] : (await this.ports.log.recent(COMMANDER_LIMITS.history)).filter((earlier) => {
      const other = this.live.get(earlier.id);
      return !other || isOver(other.exchange);
    }).map((earlier) => this.current(earlier));
    const onScreen = { companyId: exchange.companyId, path: live.path };
    const [screen, situation] = await Promise.all([
      this.onScreen(api, onScreen.companyId, onScreen.path),
      within<string | null>(COMMANDER_LIMITS.situationMs, this.ports.situation.describe(api, onScreen), () => null).catch(() => null),
    ]);
    const changed = situation && situation !== session.heard ? situation : null;
    if (situation) session.heard = situation;
    live.outcomes ??= this.unheard.splice(0);
    session.introduced = true;
    return messageFrame({
      persona: exchange.persona, now: this.ports.now(), history, onScreen: screen, situation: changed, outcomes: live.outcomes,
      words: exchange.question, doubtful: live.doubt !== null, agreed: live.mayChange, carriedOut: live.carriedOut,
    });
  }

  private async onScreen(api: OperatorApi, companyId: string | null, path: string | null): Promise<string | null> {
    const name = companyId ? await within(COMMANDER_LIMITS.situationMs, this.companyName(api, companyId), () => null) : null;
    const parts = [name, path ? `page ${path}` : null].filter(Boolean);
    return parts.length ? parts.join(", ") : null;
  }

  private async companyName(api: OperatorApi, companyId: string): Promise<string | null> {
    const known = this.companyNames.get(companyId);
    if (known) return known;
    const answer = await api.request("GET", `/companies/${companyId}`).catch(() => null);
    const name = answer?.status === 200 ? (answer.body as { name?: unknown } | null)?.name : null;
    if (typeof name !== "string") return null;
    this.companyNames.set(companyId, name);
    return name;
  }

  private async finish(live: Live, outcome: EngineOutcome): Promise<void> {
    const exchange = live.exchange;
    if (isOver(exchange)) return;
    // What a stopped question still wanted to do goes with it.
    if (live.stopRequested) this.lapse(live);
    const overheard = !live.stopRequested && !live.silenced && outcome.kind === "done" && live.doubt !== null && isNotForMe(live.doubt);
    if (!overheard && !live.stopRequested && !this.closed) this.meant(live);
    if (overheard) exchange.status = "overheard";
    else if (live.stopRequested) exchange.status = "stopped";
    else if (live.silenced) {
      exchange.status = "failed";
      exchange.failure = this.failure(live, "No answer came for two minutes, so it was stopped.");
    } else if (outcome.kind === "done") exchange.status = "done";
    else if (outcome.kind === "interrupted") exchange.status = "stopped";
    else {
      exchange.status = "failed";
      exchange.failure = outcome.failure ?? this.failure(live, "That did not work.");
    }
    // The operator's actions happened; when the model cannot say so, WispOS does.
    if (live.carriedOut.length && exchange.status !== "done") {
      exchange.answer = serverReport(live.carriedOut);
      exchange.status = "done";
      exchange.failure = null;
    }
    for (const step of exchange.steps) if (step.status === "running") step.status = "failed";
    if (!overheard) this.said = exchange.answer;
    exchange.finishedAt = this.ports.now().toISOString();
    const final = snapshot(exchange);
    for (const follower of live.followers) {
      follower.event({ type: "exchange", exchange: final });
      follower.end();
    }
    live.followers.clear();
    live.end();
    await this.record(live);
  }

  private cutOff(live: Live): EngineOutcome {
    return { kind: "failed", failure: { ...this.failure(live, "WispOS stopped before this question was answered."), code: "interrupted" }, contextTokens: 0 };
  }

  private failure(live: Live, message: string): CommanderFailure {
    return { code: "failed", engine: live.engine, message, retryAt: null };
  }

  /** An exchange stays in memory while it runs, while an action in it waits for the operator, and until its last line is written. */
  private async record(live: Live): Promise<void> {
    if (live.doubt !== null) {
      if (isOver(live.exchange)) setTimeout(() => this.live.delete(live.exchange.id), COMMANDER_LIMITS.overheardMs).unref?.();
      return;
    }
    live.unwritten++;
    await this.ports.log.append(snapshot(live.exchange), live.engine)
      .catch((error) => this.ports.warn({ err: error }, "The commander could not write its conversation log"));
    live.unwritten--;
    const waits = live.unwritten > 0 || live.exchange.confirmations.some((confirmation) => confirmation.decision === null);
    if (isOver(live.exchange) && !waits) this.live.delete(live.exchange.id);
  }

  private settle(entries: Pending[], decision: NonNullable<CommanderConfirmation["decision"]>): void {
    const lives = new Set<Live>();
    for (const pending of entries) {
      pending.confirmation.decision = decision;
      this.pending.delete(pending.confirmation.id);
      const outcome = confirmationOutcome(pending.confirmation);
      if (outcome) this.unheard.push(outcome);
      this.emit(pending.live, { type: "confirmation", confirmation: { ...pending.confirmation } });
      lives.add(pending.live);
    }
    for (const live of lives) void this.record(live);
  }

  /** A new question goes past what still waited for an answer; a stopped one only takes its own along. */
  private lapse(of?: Live): void {
    this.settle([...this.pending.values()].filter((pending) => !of || pending.live === of), "lapsed");
  }

  /** In order; the first that fails ends it, and the rest is not carried out. */
  private async carryOut(entries: Pending[], api: OperatorApi): Promise<ActionResult[]> {
    const results: ActionResult[] = [];
    let failed = false;
    for (const { confirmation, requests } of entries) {
      if (failed) {
        results.push({ action: confirmation.action, outcome: "skipped", message: null });
        continue;
      }
      let message: string | null = null;
      for (const request of requests) {
        const answer = await api.request(request.method, request.path, request.body).catch((error) => {
          this.ports.warn({ err: error }, "An action the operator agreed to failed");
          return null;
        });
        if (!answer || answer.status >= 400) {
          message = answer ? problemText(answer.body, answer.status) : "It did not work.";
          break;
        }
      }
      failed = message !== null;
      results.push({ action: confirmation.action, outcome: failed ? "failed" : "done", message });
    }
    return results;
  }

  private emit(live: Live, event: CommanderEvent): void {
    for (const follower of live.followers) follower.event(event);
  }

  /** What it looks up does not show yet that the words were for it: it may find that they were not. */
  private addStep(live: Live, step: CommanderStep): void {
    this.touch(live);
    live.produced = true;
    live.exchange.steps.push(step);
    this.emit(live, { type: "step", step: { ...step } });
  }

  private setStep(live: Live, step: CommanderStep, status: CommanderStep["status"]): void {
    this.touch(live);
    step.status = status;
    this.emit(live, { type: "step", step: { ...step } });
  }

  private labelOf(tool: CommanderTool, args: Record<string, unknown>): string {
    try {
      return tool.label(args);
    } catch {
      return tool.name.replace(/_/g, " ");
    }
  }

  /** Something happened: the silence that ends an answer starts again. */
  private touch(live: Live): void {
    if (!live.sending) return;
    clearTimeout(live.silenceTimer);
    live.silenceTimer = setTimeout(() => {
      live.silenced = true;
      this.interrupt(live);
    }, COMMANDER_LIMITS.silenceMs);
  }

  /** Asks the engine to stop, and ends its process when it does not. */
  private interrupt(live: Live): void {
    const session = live.sending;
    if (!session || live.killTimer) return;
    void session.handle.interrupt().catch(() => undefined);
    live.killTimer = setTimeout(() => {
      void session.handle.close().catch((error) => this.ports.warn({ err: error }, "The commander could not end its engine"));
    }, COMMANDER_LIMITS.killMs);
  }

  private serially<T>(work: () => Promise<T>): Promise<T> {
    const run = this.sessionWork.then(work, work);
    this.sessionWork = run.catch(() => undefined);
    return run;
  }

  /** The open session, or a new one when the engine, the level, a file or its length make it out of date. */
  private async sessionFor(persona: CommanderPersona, renew: boolean): Promise<Session> {
    const settings = await this.ports.settings.read();
    if (this.closed) throw new EngineFailure({ code: "interrupted", engine: settings.engine, message: "WispOS is stopping.", retryAt: null });
    const [soul, agents, memory] = await Promise.all([
      this.ports.files.read(soulOf(persona)), this.ports.files.read("agents"), this.ports.files.read("memory"),
    ]);
    const key: SessionKey = { engine: settings.engine, level: settings.level, persona, soul: soul.hash, agents: agents.hash, memory: memory.hash };
    const current = this.session;
    if (!renew && current && !current.handle.closed && !this.stale && current.contextTokens <= COMMANDER_LIMITS.contextTokens
      && (Object.keys(key) as Array<keyof SessionKey>).every((name) => current.key[name] === key[name])) return current;
    await this.closeSession();
    const engine = this.ports.engines.find((candidate) => candidate.id === settings.engine);
    if (!engine?.installed()) {
      const name = engine?.name ?? settings.engine;
      throw new EngineFailure({ code: "not_installed", engine: settings.engine, message: `${name} is not on this computer.`, retryAt: null });
    }
    const token = this.ports.newToken();
    // The engine connects to its tools while it starts, before `open` resolves.
    this.token = token;
    try {
      const handle = await engine.open({
        instructions: systemPrompt([soul, agents, memory]),
        level: settings.level,
        tools: { url: this.ports.toolsUrl, token },
        folder: this.ports.folder,
      });
      this.stale = false;
      this.session = { handle, key, heard: null, introduced: false, contextTokens: 0 };
      return this.session;
    } catch (error) {
      this.token = null;
      throw error;
    }
  }

  private async closeSession(): Promise<void> {
    const session = this.session;
    this.session = null;
    this.token = null;
    await session?.handle.close();
  }

  /** The API as the tools of an exchange may use it. */
  private apiFor(live: Live): OperatorApi {
    const api = this.ports.api[live.exchange.persona];
    if (live.mayChange) return api;
    return {
      request: async (method, path, body) => {
        if (needsClearWord(method, path)) throw new ToolProblem(UNCLEAR_NOTE);
        if (method !== "GET") this.meant(live);
        return api.request(method, path, body);
      },
    };
  }

  /** The commander's files as the tools of an exchange may use them. */
  private filesFor(live: Live): CommanderFileStore {
    const { files, logOwnChange, warn } = this.ports;
    return {
      readAll: () => files.readAll(),
      read: (id) => files.read(id),
      versions: (id) => files.versions(id),
      readVersion: (id, version) => files.readVersion(id, version),
      write: async (id, content, baseHash, source) => {
        if (!live.mayChange) throw new ToolProblem(UNCLEAR_NOTE);
        const file = await files.write(id, content, baseHash, source);
        this.knowOwnWrite(file);
        await logOwnChange(live.exchange.persona, file).catch((error) => warn({ err: error }, "The commander's change to its own file is missing in the activity"));
        return file;
      },
    };
  }

  /** What the commander wrote itself, the session that wrote it knows already. */
  private knowOwnWrite(file: CommanderFile): void {
    const session = this.session;
    if (!session) return;
    if (file.id === "agents") session.key.agents = file.hash;
    else if (file.id === "memory") session.key.memory = file.hash;
    else if (file.id === soulOf(session.key.persona)) session.key.soul = file.hash;
  }

  private restartIdle(): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (!this.running && !this.queue.length) void this.serially(() => this.closeSession());
    }, COMMANDER_LIMITS.idleMs);
    this.idleTimer.unref?.();
  }
}
