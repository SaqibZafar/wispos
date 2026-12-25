import type { z } from "zod";
import type {
  CommanderEngine,
  CommanderExchange,
  CommanderFailure,
  CommanderFile,
  CommanderFileId,
  CommanderFileVersion,
  CommanderFileVersionSource,
  CommanderFiles,
  CommanderLevel,
  CommanderPersona,
  CommanderSettings,
} from "@paperclipai/shared";

// ------------------------------------------------------------ the engines

/** What an engine reports while it answers. */
export interface EngineListener {
  /** The next piece of the answer. */
  text(delta: string): void;
  /** A new message begins; what follows is a paragraph of its own. */
  paragraph(): void;
  /** One of the engine's own tools, such as its web search. Tools of the commander report themselves. */
  toolStarted(id: string, name: string): void;
  toolFinished(id: string, ok: boolean): void;
}

export interface EngineOutcome {
  kind: "done" | "interrupted" | "failed";
  /** Set exactly when `kind` is "failed". */
  failure: CommanderFailure | null;
  /** How much the conversation has grown to, in tokens. A long one is slow, so the next question starts a new session. */
  contextTokens: number;
}

/** One conversation with a model, in one process that stays alive between questions. One question at a time. */
export interface EngineSession {
  send(message: string, listener: EngineListener): Promise<EngineOutcome>;
  /** Ends the answer in progress; `send` then resolves as "interrupted". The session can go on. */
  interrupt(): Promise<void>;
  close(): Promise<void>;
  /** The process has ended, by itself or through `close`. */
  readonly closed: boolean;
}

export interface EngineOptions {
  /** The whole system prompt. */
  instructions: string;
  level: CommanderLevel;
  /** The commander's tools: an MCP server of this process, behind a secret that only this session knows. */
  tools: { url: string; token: string };
  /** An empty folder outside any repository. */
  folder: string;
}

export interface Engine {
  readonly id: CommanderEngine;
  /** "Claude" or "Codex". */
  readonly name: string;
  /** The model behind each level, by its name for people. */
  readonly models: Record<CommanderLevel, string>;
  installed(): boolean;
  /** Starts the process. Rejects with an `EngineFailure` when that is impossible. */
  open(options: EngineOptions): Promise<EngineSession>;
}

export class EngineFailure extends Error {
  constructor(readonly failure: CommanderFailure) {
    super(failure.message);
  }
}

// ------------------------------------------------------------ what it keeps

/** The souls, the instructions and the memory, as files that people can also open and change themselves. */
export interface CommanderFileStore {
  readAll(): Promise<CommanderFiles>;
  read(id: CommanderFileId): Promise<CommanderFile>;
  /** Rejects with `FileConflict` when `baseHash` no longer names the content, and with `FileRefused` when the content cannot be accepted. */
  write(id: CommanderFileId, content: string, baseHash: string, source: CommanderFileVersionSource): Promise<CommanderFile>;
  /** Newest first. */
  versions(id: CommanderFileId): Promise<CommanderFileVersion[]>;
  readVersion(id: CommanderFileId, version: string): Promise<string | null>;
}

export class FileConflict extends Error {
  constructor(readonly current: CommanderFile) {
    super("The file was changed in the meantime.");
  }
}
export class FileRefused extends Error {}

export interface CommanderSettingsStore {
  read(): Promise<CommanderSettings>;
  write(settings: CommanderSettings): Promise<void>;
}

/** Every exchange that is over, in the order they ended. */
export interface ConversationLog {
  /** A line when an exchange starts, when it ends and when a confirmation in it is decided. `engine`: the one that answers it, for an exchange that a crash cut off. */
  append(exchange: CommanderExchange, engine?: CommanderEngine): Promise<void>;
  /** The exchange as it was last written, or null. Only this month and the last are looked through: it is asked for what was just said. */
  find(id: string): Promise<CommanderExchange | null>;
  /** Newest first. */
  page(options: { before?: string; limit: number }): Promise<{ exchanges: CommanderExchange[]; more: boolean }>;
  /** The latest exchanges since the last `startFresh`, oldest first, for a session that has to pick up the thread. */
  recent(limit: number): Promise<CommanderExchange[]>;
  /** What was said before stays in the log, but no session is told about it any more. */
  startFresh(): Promise<void>;
  search(words: string, limit: number): Promise<CommanderExchange[]>;
}

// ------------------------------------------------------------ what it can do

export type ApiMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export interface ApiAnswer {
  status: number;
  body: unknown;
}

/**
 * This server's own API, called as the operator and in the commander's name,
 * without a network hop. Every rule of a route applies: its checks, its
 * approval gates and budgets, and its entry in the activity log.
 */
export interface OperatorApi {
  request(method: ApiMethod, path: string, body?: unknown): Promise<ApiAnswer>;
}

/** An action that waits for the operator's word: the request that will be sent then, and what they are asked. */
export interface PlannedAction {
  /** A complete question, such as "Delete the project Website in Acme?" */
  action: string;
  detail: string | null;
  dangerous: boolean;
  requests: Array<{ method: ApiMethod; path: string; body?: unknown }>;
}

/** What a tool gets to work with. */
export interface ToolContext {
  readonly persona: CommanderPersona;
  readonly api: OperatorApi;
  readonly files: CommanderFileStore;
  readonly log: ConversationLog;
  /** Puts an action before the operator and returns at once. Nothing happens until they agree. */
  plan(action: PlannedAction): void;
  /** Opens a page of the app in front of the operator. */
  show(path: string): void;
}

export interface CommanderTool {
  name: string;
  description: string;
  schema: z.ZodObject;
  /** Changes nothing. */
  readOnly: boolean;
  /** Whether this call only looks something up, for a tool where `readOnly` does not tell. Must not throw. */
  looksUp?(args: Record<string, unknown>): boolean;
  /** What the screen says while it runs, such as "Reading the tasks of Acme". Must not throw. */
  label(args: Record<string, unknown>): string;
  /** The result goes to the model as JSON, so it holds only what helps to answer. Throws `ToolProblem` for what the model can put right. */
  run(args: Record<string, unknown>, context: ToolContext): Promise<unknown>;
}

/** Something the model should know about and can react to; its message goes to the model as it is. */
export class ToolProblem extends Error {}

/** The state of everything it commands, for the top of each question, so that "how are things?" needs no tool. */
export interface Situation {
  describe(api: OperatorApi, onScreen: { companyId: string | null; path: string | null }): Promise<string>;
}
