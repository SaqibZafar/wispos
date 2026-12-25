import { z } from "zod";

/**
 * The commander: Wisp or Ultron, one for the whole installation. It stands
 * above every company, belongs to none, and cannot be deleted. The persona is
 * a preference of the window; what the commander is and may do is the same for
 * both. How it works: doc/commander.md.
 */

export const COMMANDER_PERSONAS = ["wisp", "ultron"] as const;
export type CommanderPersona = (typeof COMMANDER_PERSONAS)[number];
export const COMMANDER_PERSONA_NAMES: Record<CommanderPersona, string> = { wisp: "Wisp", ultron: "Ultron" };

// ------------------------------------------------------------------ its files

/** Each persona has a soul of its own; the instructions and the memory are shared. */
export const COMMANDER_FILE_IDS = ["soul-wisp", "soul-ultron", "agents", "memory"] as const;
export type CommanderFileId = (typeof COMMANDER_FILE_IDS)[number];
export const COMMANDER_FILE_MAX_BYTES = 128 * 1024;

export interface CommanderFile {
  id: CommanderFileId;
  /** Below the commander's folder, such as "ultron/SOUL.md". */
  path: string;
  content: string;
  /** Names this content. A change sends it back as `baseHash`, so that nobody overwrites what they have not seen. */
  hash: string;
  /** Still the text WispOS came with. */
  isOriginal: boolean;
  /** Null while it was never changed. */
  updatedAt: string | null;
}

export interface CommanderFiles {
  /** The folder on this computer. The files may also be edited there. */
  folder: string;
  files: CommanderFile[];
}

/** `editor`: saved in the app. `disk`: changed outside it. `commander`: written by the commander itself (its memory). */
export type CommanderFileVersionSource = "original" | "editor" | "disk" | "commander" | "restored";

export interface CommanderFileVersion {
  id: string;
  savedAt: string;
  bytes: number;
  source: CommanderFileVersionSource;
}

export const updateCommanderFileSchema = z.object({
  content: z.string().max(COMMANDER_FILE_MAX_BYTES),
  baseHash: z.string().min(1).max(128),
}).strict();
export type UpdateCommanderFile = z.infer<typeof updateCommanderFileSchema>;

/** `version`: an id from the history, or "original" for the text WispOS came with. */
export const restoreCommanderFileSchema = z.object({
  version: z.string().min(1).max(200),
  baseHash: z.string().min(1).max(128),
}).strict();
export type RestoreCommanderFile = z.infer<typeof restoreCommanderFileSchema>;

// --------------------------------------------------------------- its settings

/** The program on this computer that thinks for it, on the sign-in that program already has. */
export const COMMANDER_ENGINES = ["claude", "codex"] as const;
export type CommanderEngine = (typeof COMMANDER_ENGINES)[number];
/** How long it may think: a quick answer or a considered one. Each engine has its own model for each level. */
export const COMMANDER_LEVELS = ["quick", "balanced", "thorough"] as const;
export type CommanderLevel = (typeof COMMANDER_LEVELS)[number];

export interface CommanderSettings {
  engine: CommanderEngine;
  level: CommanderLevel;
}
export const DEFAULT_COMMANDER_SETTINGS: CommanderSettings = { engine: "claude", level: "balanced" };

export const updateCommanderSettingsSchema = z.object({
  engine: z.enum(COMMANDER_ENGINES).optional(),
  level: z.enum(COMMANDER_LEVELS).optional(),
}).strict().refine((value) => value.engine !== undefined || value.level !== undefined, { message: "Provide engine or level" });
export type UpdateCommanderSettings = z.infer<typeof updateCommanderSettingsSchema>;

export interface CommanderEngineOption {
  engine: CommanderEngine;
  /** "Claude" or "Codex". */
  name: string;
  /** The program is on this computer. Whether it is signed in shows with the first question. */
  installed: boolean;
  /** The model behind each level, by its name for people. */
  models: Record<CommanderLevel, string>;
}

export interface CommanderState {
  /** Why there is no commander on this installation, or null. It acts with the authority of the person at this computer, so it only exists where that person is the operator. */
  unavailable: "not_local" | null;
  settings: CommanderSettings;
  engines: CommanderEngineOption[];
  /** The exchanges still in progress, oldest first, so that a page that was reloaded can follow them again. */
  open: string[];
  /** The actions that still wait for the operator's word, oldest first. */
  confirmations: CommanderConfirmation[];
}

// ---------------------------------------------------------------- exchanges

/**
 * `waiting`: behind another question. All after `working` are final. `overheard`: the words were meant for somebody
 * else, so there is no answer and nothing of them is kept.
 */
export type CommanderExchangeStatus = "waiting" | "working" | "done" | "stopped" | "failed" | "overheard";
export const isCommanderExchangeOver = (status: CommanderExchangeStatus): boolean => status !== "waiting" && status !== "working";

/** Something it does on the way to the answer, for the screen: "Reading the tasks of Acme". */
export interface CommanderStep {
  id: string;
  label: string;
  status: "running" | "done" | "failed";
  /** It only looks something up, which the page says aloud. Missing in conversations from before this was noted. */
  looksUp?: boolean;
}

/** `lapsed`: the conversation went on without an answer, so the action was dropped. */
export type CommanderConfirmationDecision = "agreed" | "refused" | "lapsed";

/**
 * An action that only happens when the operator agrees. The server writes these
 * words from the request it will carry out, never the model.
 */
export interface CommanderConfirmation {
  id: string;
  /** A complete question, such as "Delete the project Website in Acme?" */
  action: string;
  /** What else there is to know, such as the new values. */
  detail: string | null;
  /** It cannot be undone. */
  dangerous: boolean;
  /** Null while it waits for the operator's word. */
  decision: CommanderConfirmationDecision | null;
}

export type CommanderFailureCode =
  /** The program is signed out or its sign-in was refused. */
  | "signed_out"
  /** The plan's limit is used up; `retryAt` says until when, if known. */
  | "limit_reached"
  /** The program is not on this computer. */
  | "not_installed"
  /** The server or the program ended before the answer was complete. */
  | "interrupted"
  | "failed";

export interface CommanderFailure {
  code: CommanderFailureCode;
  engine: CommanderEngine;
  /** One sentence for people. */
  message: string;
  retryAt: string | null;
}

export interface CommanderExchange {
  id: string;
  persona: CommanderPersona;
  /** Null for the report that follows a decision about a confirmation. */
  question: string | null;
  /** Markdown. Grows while the status is `working`. */
  answer: string;
  status: CommanderExchangeStatus;
  steps: CommanderStep[];
  confirmations: CommanderConfirmation[];
  failure: CommanderFailure | null;
  /** The company that was on screen. */
  companyId: string | null;
  startedAt: string;
  finishedAt: string | null;
}

/**
 * One line of the stream `GET /commander/exchanges/:id/events` (NDJSON). The
 * first line is the whole exchange so far, and the last one is the exchange
 * with its final status; then the stream ends.
 */
export type CommanderEvent =
  | { type: "exchange"; exchange: CommanderExchange }
  /** Add this to the answer. */
  | { type: "text"; text: string }
  /** A new step, or a known one with a new status. */
  | { type: "step"; step: CommanderStep }
  | { type: "confirmation"; confirmation: CommanderConfirmation }
  /** The commander wants the operator to see a page of the app. */
  | { type: "show"; path: string }
  /** Nothing new; the connection still stands. */
  | { type: "alive" };

const onScreen = {
  persona: z.enum(COMMANDER_PERSONAS),
  /** What the operator has in front of them. */
  companyId: z.uuid().nullable().default(null),
  path: z.string().max(2_000).nullable().default(null),
};

/** The page is open and a question may come: the engine starts now, so that the answer does not have to wait for it. */
export const prepareCommanderSchema = z.object({ persona: z.enum(COMMANDER_PERSONAS) }).strict();
export type PrepareCommander = z.infer<typeof prepareCommanderSchema>;

export const COMMANDER_QUESTION_MAX_LENGTH = 20_000;

/** `id` comes from the page: sending the same question again after a lost answer does not ask it twice. */
export const askCommanderSchema = z.object({
  id: z.uuid(),
  text: z.string().trim().min(1).max(COMMANDER_QUESTION_MAX_LENGTH),
  /** False for words that the open microphone heard after an answer, without the name: the commander tells whether they were meant for it. */
  named: z.boolean().default(true),
  ...onScreen,
}).strict();
export type AskCommander = z.infer<typeof askCommanderSchema>;

/** The operator's word on confirmations. Agreeing carries them out and starts an exchange that reports how it went. */
export const decideCommanderConfirmationsSchema = z.object({
  /** The id of the exchange that reports. */
  id: z.uuid(),
  confirmationIds: z.array(z.uuid()).min(1).max(50),
  agreed: z.boolean(),
  ...onScreen,
}).strict();
export type DecideCommanderConfirmations = z.infer<typeof decideCommanderConfirmationsSchema>;

export interface CommanderDecision {
  /** Null after a refusal: there is nothing to report. */
  exchange: CommanderExchange | null;
}

/** Newest first. */
export interface CommanderConversation {
  exchanges: CommanderExchange[];
  /** Older ones exist; ask for those before the last id of this page. */
  more: boolean;
}

export const commanderConversationQuerySchema = z.object({
  before: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
}).strict();
