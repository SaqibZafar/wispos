import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import type { CommanderFailure, CommanderLevel } from "@paperclipai/shared";
import {
  classifyCodexAuthRefreshFailure,
  extractCodexRetryNotBefore,
  isCodexProviderQuotaError,
  readCodexHostAccount,
  resolveHostCodexCommand,
} from "@paperclipai/adapter-codex-local/server";
import { SERVER_ENVIRONMENT_MARKER_KEY } from "@paperclipai/adapter-utils/remote-command-environment";
import { killWindowsProcessTree, windowsWorkingFolderError } from "@paperclipai/adapter-utils/windows-process";
import { logger } from "../../../middleware/logger.js";
import { EngineFailure, type Engine, type EngineListener, type EngineOptions, type EngineOutcome, type EngineSession } from "../application/ports.js";
import { AnswerText } from "../domain/answer-text.js";
import { CodexRpc } from "./codex-rpc.js";

/** From the models `model/list` offers a ChatGPT plan; a model that is not offered falls back to the account's default. */
const LEVELS: Record<CommanderLevel, { model: string; effort: string; name: string }> = {
  quick: { model: "gpt-6-luna", effort: "low", name: "GPT-6-Luna" },
  balanced: { model: "gpt-6.3-astra", effort: "low", name: "GPT-6.3-Astra" },
  thorough: { model: "gpt-6.3-astra", effort: "medium", name: "GPT-6.3-Astra, thinking longer" },
};

const MCP_SERVER = "wispos";
/** Tools and parts of the person's own Codex set-up that the commander must not have. */
const FEATURES_OFF = [
  "shell_tool", "unified_exec", "apps", "plugins", "remote_plugin", "hooks", "memories", "image_generation", "view_image",
  "browser_use", "browser_use_external", "computer_use", "in_app_browser", "in_app_local_automation", "goals", "sleep_tool",
  "tool_suggest", "multi_agent", "multi_agent_v2", "skill_mcp_dependency_install", "mcp_connection_sharing",
];

const SIGNED_OUT = "Codex is signed out on this computer. Open a terminal, run codex and sign in.";
const API_KEY = "Codex on this computer is set up with an API key. WispOS only uses a ChatGPT sign-in: run codex login in a terminal.";
const NOT_INSTALLED = "Codex is not on this computer.";
const STOPPED = "Codex stopped before the answer was complete.";
const STDERR_KEEP = 16 * 1024;
const START_MS = 30_000;
const REQUEST_MS = 15_000;
const LIMITS_MS = 5_000;

const WITHHELD = new Set([
  "DATABASE_URL", "BETTER_AUTH_SECRET", SERVER_ENVIRONMENT_MARKER_KEY, "NOTIFY_SOCKET", "LISTEN_FDS", "LISTEN_PID", "LISTEN_FDNAMES",
  "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SESSION", "CLAUDE_CODE_PARENT_SESSION", "OPENAI_API_KEY", "CODEX_API_KEY",
]);

/** The server's secrets and markers stay out, and so do API keys: it works on the sign-in in the person's own CODEX_HOME. */
export function codexEnvironment(base: NodeJS.ProcessEnv, token: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    const name = key.toUpperCase();
    if (value === undefined || WITHHELD.has(name) || name.startsWith("PAPERCLIP") || name.startsWith("CLAUDECODE")) continue;
    env[key] = value;
  }
  return { ...env, WISPOS_COMMANDER_TOKEN: token };
}

/**
 * The thread's own layer over the person's config.toml: the commander's MCP
 * server, whose secret Codex reads from its environment, and nothing of their
 * own MCP servers, skills, plugins, hooks, memories or notifications.
 */
export function codexThreadConfig(toolsUrl: string, theirServers: string[]): Record<string, unknown> {
  return {
    [`mcp_servers.${MCP_SERVER}`]: {
      url: toolsUrl,
      bearer_token_env_var: "WISPOS_COMMANDER_TOKEN",
      default_tools_approval_mode: "approve",
      tool_timeout_sec: 60,
    },
    ...Object.fromEntries(theirServers.filter((name) => name !== MCP_SERVER).map((name) => [`mcp_servers.${name}.enabled`, false])),
    ...Object.fromEntries(FEATURES_OFF.map((feature) => [`features.${feature}`, false])),
    notify: [],
    web_search: "live",
    "skills.include_instructions": false,
    include_apps_instructions: false,
    include_permissions_instructions: false,
    include_collaboration_mode_instructions: false,
  };
}

interface ListedModel { id: string; isDefault: boolean; efforts: string[]; defaultEffort: string }

export function chooseModel(level: CommanderLevel, listed: ListedModel[]): { model: string; effort: string } {
  const wanted = LEVELS[level];
  const model = listed.find((entry) => entry.id === wanted.model) ?? listed.find((entry) => entry.isDefault);
  if (!model) return { model: wanted.model, effort: wanted.effort };
  return { model: model.id, effort: model.efforts.includes(wanted.effort) ? wanted.effort : model.defaultEffort };
}

const CITE_OPEN = "\ue200";
const CITE_CLOSE = "\ue201";
/** Longer than any source mark: a start without an end is then let through rather than swallowing the answer. */
const CITE_MAX = 300;

/**
 * Codex marks its web sources inline between two private-use characters,
 * which a screen shows as stray words and a voice reads out. Drops them,
 * holding back the start of a mark until its end has come.
 */
export function withoutCitations(held: string, delta: string): { text: string; held: string } {
  let rest = held + delta;
  let text = "";
  for (;;) {
    const open = rest.indexOf(CITE_OPEN);
    if (open < 0) return { text: text + rest, held: "" };
    text += rest.slice(0, open);
    const close = rest.indexOf(CITE_CLOSE, open);
    if (close < 0) return rest.length - open > CITE_MAX ? { text: text + rest.slice(open + 1), held: "" } : { text, held: rest.slice(open) };
    rest = rest.slice(close + 1);
  }
}

type Json = Record<string, unknown>;
const record = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : {});
const text = (value: unknown) => (typeof value === "string" ? value : "");

function listedModels(result: unknown): ListedModel[] {
  return (Array.isArray(record(result).data) ? record(result).data as unknown[] : []).map((entry) => {
    const model = record(entry);
    const efforts = Array.isArray(model.supportedReasoningEfforts) ? model.supportedReasoningEfforts as unknown[] : [];
    return {
      id: text(model.model) || text(model.id),
      isDefault: model.isDefault === true,
      efforts: efforts.map((effort) => text(record(effort).reasoningEffort)),
      defaultEffort: text(model.defaultReasoningEffort),
    };
  }).filter((model) => model.id);
}

interface Turn {
  listener: EngineListener;
  answer: AnswerText;
  resolve(outcome: EngineOutcome): void;
  /** Its id, once the app-server has given one. */
  started: Promise<string | null>;
  interrupted: boolean;
  /** Web searches still running. */
  searches: Set<string>;
  context: number;
  error: Json | null;
  /** The start of a source mark whose end has not come yet. */
  held: string;
}

class CodexSession implements EngineSession {
  closed = false;
  private readonly rpc: CodexRpc;
  private threadId = "";
  private effort = "low";
  private turn: Turn | null = null;
  private stderr = "";
  /** The plan's windows as last reported, to tell when a used-up limit resets. */
  private windows: Record<string, Json> = {};
  private readonly exited: Promise<void>;

  constructor(private readonly child: ChildProcessWithoutNullStreams) {
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => { this.stderr = (this.stderr + chunk).slice(-STDERR_KEEP); });
    this.rpc = new CodexRpc(child.stdout, child.stdin, (method, params) => this.notification(method, params));
    this.exited = new Promise((resolve) => child.once("close", () => {
      this.closed = true;
      this.rpc.fail(new Error(STOPPED));
      this.end({ kind: "failed", failure: failure("interrupted", STOPPED), contextTokens: this.turn?.context ?? 0 });
      resolve();
    }));
  }

  /** Signs in as the account this computer has, then starts a thread that is not saved anywhere. */
  async start(options: EngineOptions): Promise<void> {
    await this.rpc.request("initialize", {
      clientInfo: { name: "wispos", title: "WispOS", version: "1" },
      capabilities: { experimentalApi: true, requestAttestation: false },
    }, START_MS);
    this.rpc.notify("initialized", {});
    const account = readCodexHostAccount(await this.rpc.request("account/read", { refreshToken: false }, REQUEST_MS));
    if (!account?.signedIn) throw new EngineFailure(failure("signed_out", SIGNED_OUT));
    if (account.method === "api_key") throw new EngineFailure(failure("signed_out", API_KEY));
    const config = record(record(await this.rpc.request("config/read", { cwd: options.folder }, REQUEST_MS)).config);
    const { model, effort } = chooseModel(options.level, listedModels(await this.rpc.request("model/list", {}, REQUEST_MS)));
    this.effort = effort;
    const started = record(await this.rpc.request("thread/start", {
      model,
      cwd: options.folder,
      // No environment: no shell, no files, no patches. Read-only and never asking are the second line.
      environments: [],
      sandbox: "read-only",
      approvalPolicy: "never",
      ephemeral: true,
      // The person's own speed tier would spend their plan faster.
      serviceTier: null,
      // Replaces Codex's own persona; developer instructions would only be added to it.
      baseInstructions: options.instructions,
      config: codexThreadConfig(options.tools.url, Object.keys(record(config.mcp_servers))),
    }, START_MS));
    this.threadId = text(record(started.thread).id);
    // Codex always reads AGENTS.md from CODEX_HOME, and no setting turns that off.
    const sources = Array.isArray(started.instructionSources) ? started.instructionSources : [];
    if (sources.length) logger.warn({ sources }, "Codex added the person's own AGENTS.md to the commander's instructions");
  }

  send(message: string, listener: EngineListener): Promise<EngineOutcome> {
    if (this.turn) throw new Error("Codex answers one question at a time.");
    if (this.closed) return Promise.resolve({ kind: "failed", failure: failure("interrupted", "Codex had stopped."), contextTokens: 0 });
    return new Promise((resolve) => {
      const request = this.rpc.request("turn/start", {
        threadId: this.threadId,
        input: [{ type: "text", text: message, text_elements: [] }],
        effort: this.effort,
      }, REQUEST_MS);
      const turn: Turn = {
        listener, answer: new AnswerText(listener), resolve, interrupted: false, searches: new Set(), context: 0, error: null, held: "",
        started: request.then((result) => text(record(record(result).turn).id) || null, () => null),
      };
      this.turn = turn;
      request.catch((error: Error) => {
        if (this.turn === turn && !this.closed) this.end({ kind: "failed", failure: this.failureFrom({ message: error.message }), contextTokens: 0 });
      });
    });
  }

  async interrupt(): Promise<void> {
    const turn = this.turn;
    if (!turn || this.closed) return;
    turn.interrupted = true;
    const turnId = await turn.started;
    if (!turnId || this.turn !== turn) return;
    await this.rpc.request("turn/interrupt", { threadId: this.threadId, turnId }, REQUEST_MS).catch(() => undefined);
  }

  async close(): Promise<void> {
    if (!this.closed) {
      this.child.stdin.end();
      if (process.platform === "win32" && this.child.pid) await killWindowsProcessTree(this.child.pid);
      else this.child.kill("SIGKILL");
    }
    await this.exited;
  }

  private notification(method: string, params: Json): void {
    if (method === "account/rateLimits/updated") {
      this.noteLimits(params.rateLimits);
      return;
    }
    const turn = this.turn;
    if (!turn || (params.threadId !== undefined && params.threadId !== this.threadId)) return;
    const item = record(params.item);
    if (method === "item/agentMessage/delta") {
      const clean = withoutCitations(turn.held, text(params.delta));
      turn.held = clean.held;
      if (clean.text) turn.answer.write(clean.text);
    } else if (method === "item/started" && item.type === "agentMessage") {
      turn.held = "";
      // Not every model marks its messages.
      turn.answer.begin(item.phase === "final_answer" ? "answer" : item.phase === "commentary" ? "aside" : null);
    } else if (method === "item/started" && item.type === "mcpToolCall") turn.answer.drop();
    else if (method === "item/started" && item.type === "webSearch" && typeof item.id === "string") {
      turn.answer.drop();
      turn.searches.add(item.id);
      turn.listener.toolStarted(item.id, "web_search");
    } else if (method === "item/completed" && item.type === "webSearch" && typeof item.id === "string" && turn.searches.delete(item.id)) {
      turn.listener.toolFinished(item.id, true);
    } else if (method === "thread/tokenUsage/updated") {
      turn.context = Number(record(record(params.tokenUsage).last).totalTokens) || turn.context;
    } else if (method === "error" && params.willRetry !== true) turn.error = record(params.error);
    else if (method === "turn/completed") {
      const result = record(params.turn);
      if (result.status === "completed") {
        turn.answer.release();
        this.end({ kind: "done", failure: null, contextTokens: turn.context });
      } else if (result.status === "interrupted" || turn.interrupted) this.end({ kind: "interrupted", failure: null, contextTokens: turn.context });
      else void this.fail(turn, result.error ? record(result.error) : turn.error);
    }
  }

  /** Updates come sparse: a window that is not in one keeps what was known of it. */
  private noteLimits(limits: unknown): void {
    for (const key of ["primary", "secondary"]) {
      const window = record(limits)[key];
      if (window && typeof window === "object") this.windows[key] = window as Json;
    }
  }

  private async fail(turn: Turn, error: Json | null): Promise<void> {
    let failed = this.failureFrom(error);
    if (failed.code === "limit_reached" && !failed.retryAt) {
      const read = await this.rpc.request("account/rateLimits/read", {}, LIMITS_MS).catch(() => null);
      this.noteLimits(record(read).rateLimits);
      failed = this.failureFrom(error);
    }
    if (this.turn === turn) this.end({ kind: "failed", failure: failed, contextTokens: turn.context });
  }

  private end(outcome: EngineOutcome): void {
    const turn = this.turn;
    if (!turn) return;
    this.turn = null;
    for (const id of turn.searches) turn.listener.toolFinished(id, false);
    turn.resolve(outcome);
  }

  /** One sentence for people, with the right code for a sign-in or a used-up plan. */
  private failureFrom(error: Json | null): CommanderFailure {
    const info = error?.codexErrorInfo;
    const message = text(error?.message).trim();
    // Codex logs to stderr as it works; only without an error of the turn does that tell why it ended.
    const errorMessage = [message, text(error?.additionalDetails)].join("\n").trim() || this.stderr;
    if (info === "unauthorized" || classifyCodexAuthRefreshFailure({ errorMessage })) return failure("signed_out", SIGNED_OUT);
    if (info === "usageLimitExceeded" || isCodexProviderQuotaError({ errorMessage })) {
      const retryAt = this.resetsAt() ?? extractCodexRetryNotBefore({ errorMessage })?.toISOString() ?? null;
      return failure("limit_reached", "The Codex plan's limit is used up for now.", retryAt);
    }
    const sentence = message.split(/(?<=[.!?])\s/)[0]?.slice(0, 200);
    return failure("failed", sentence ? `Codex could not answer: ${sentence}` : "Codex could not answer.");
  }

  /** When the used-up window opens again; with both used up, the later one. */
  private resetsAt(): string | null {
    const resets = Object.values(this.windows).filter((window) => Number(window.usedPercent) >= 100).map((window) => Number(window.resetsAt)).filter((at) => at > 0);
    return resets.length ? new Date(Math.max(...resets) * 1000).toISOString() : null;
  }
}

function failure(code: CommanderFailure["code"], message: string, retryAt: string | null = null): CommanderFailure {
  return { code, engine: "codex", message, retryAt };
}

/** The Codex this computer has, as `codex app-server`, one process and one thread per session. */
export function createCodexEngine(options: { env?: NodeJS.ProcessEnv } = {}): Engine {
  const base = () => options.env ?? process.env;
  const installed = () => {
    const configured = base().CODEX_PATH?.trim();
    return configured ? fs.existsSync(configured) : resolveHostCodexCommand([], { env: base() }).command !== "codex";
  };
  return {
    id: "codex",
    name: "Codex",
    models: { quick: LEVELS.quick.name, balanced: LEVELS.balanced.name, thorough: LEVELS.thorough.name },
    installed,
    async open(engineOptions: EngineOptions): Promise<EngineSession> {
      if (!installed()) throw new EngineFailure(failure("not_installed", NOT_INSTALLED));
      const folderError = windowsWorkingFolderError(engineOptions.folder);
      if (folderError) throw new EngineFailure(failure("failed", folderError.message));
      const env = codexEnvironment(base(), engineOptions.tools.token);
      // At start Codex would write its own bundled skills into the person's CODEX_HOME; the thread could not use them anyway.
      const command = resolveHostCodexCommand(["app-server", "-c", "skills.bundled.enabled=false"], { env });
      const child = spawn(command.command, command.args, {
        cwd: engineOptions.folder,
        env,
        windowsHide: true,
        windowsVerbatimArguments: command.windowsVerbatimArguments,
        stdio: ["pipe", "pipe", "pipe"],
      });
      try {
        await new Promise<void>((resolve, reject) => {
          child.once("spawn", resolve);
          child.once("error", reject);
        });
      } catch (error) {
        const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
        throw new EngineFailure(failure(missing ? "not_installed" : "failed", missing ? NOT_INSTALLED : "Codex could not be started."));
      }
      child.on("error", () => undefined);
      const session = new CodexSession(child);
      try {
        await session.start(engineOptions);
      } catch (error) {
        const died = session.closed;
        await session.close();
        if (error instanceof EngineFailure) throw error;
        throw new EngineFailure(failure("failed", died ? "Codex stopped while it was starting." : `Codex could not start: ${(error as Error).message}`));
      }
      return session;
    },
  };
}
