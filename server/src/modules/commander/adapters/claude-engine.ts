import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { CommanderFailure, CommanderLevel } from "@paperclipai/shared";
import {
  detectClaudeLoginRequired,
  extractClaudeRetryNotBefore,
  isClaudeMaxTurnsResult,
  isClaudeProviderQuotaError,
  resolveHostClaudeCommand,
  resolveHostClaudeExecutable,
} from "@paperclipai/adapter-claude-local/server";
import { SERVER_ENVIRONMENT_MARKER_KEY } from "@paperclipai/adapter-utils/remote-command-environment";
import { killWindowsProcessTree, windowsWorkingFolderError } from "@paperclipai/adapter-utils/windows-process";
import { EngineFailure, type Engine, type EngineListener, type EngineOptions, type EngineOutcome, type EngineSession } from "../application/ports.js";
import { AnswerText } from "../domain/answer-text.js";

const LEVELS: Record<CommanderLevel, { model: string; effort: string; name: string }> = {
  quick: { model: "claude-haiku-5-5", effort: "low", name: "Haiku 5.5" },
  balanced: { model: "claude-sonnet-5-5", effort: "low", name: "Sonnet 5.5" },
  thorough: { model: "claude-opus-5-5", effort: "medium", name: "Opus 5.5" },
};

const SIGNED_OUT = "Claude is signed out on this computer. Open a terminal, run claude and sign in with /login.";
const STDERR_KEEP = 16 * 1024;

/**
 * What the process must not have: the server's own secrets and markers,
 * a Claude Code session it would think it runs inside, and an API key, since
 * it works on the sign-in this computer already has.
 */
const WITHHELD = new Set([
  "DATABASE_URL", "BETTER_AUTH_SECRET", SERVER_ENVIRONMENT_MARKER_KEY, "NOTIFY_SOCKET", "LISTEN_FDS", "LISTEN_PID", "LISTEN_FDNAMES",
  "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SESSION", "CLAUDE_CODE_PARENT_SESSION", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN",
]);

export function claudeEnvironment(base: NodeJS.ProcessEnv, token: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    const name = key.toUpperCase();
    if (value === undefined || WITHHELD.has(name) || name.startsWith("PAPERCLIP") || name.startsWith("CLAUDECODE")) continue;
    env[key] = value;
  }
  return { ...env, DISABLE_AUTOUPDATER: "1", WISPOS_COMMANDER_TOKEN: token };
}

export function claudeArguments(level: CommanderLevel, files: { systemPrompt: string; mcpConfig: string }): string[] {
  const { model, effort } = LEVELS[level];
  return [
    "--print", "--input-format", "stream-json", "--output-format", "stream-json", "--include-partial-messages", "--verbose",
    // Nothing of the person's own Claude Code set-up: no settings, hooks, plugins, slash commands or saved sessions.
    "--restricted", "--setting-sources", "", "--disable-slash-commands", "--no-session-persistence",
    "--model", model, "--effort", effort,
    "--system-prompt-file", files.systemPrompt,
    "--strict-mcp-config", "--mcp-config", files.mcpConfig,
    "--tools", "WebSearch", "--allowedTools", "mcp__wispos__*", "WebSearch",
    "--permission-prompts", "none", "--max-turns", "30",
  ];
}

type Json = Record<string, unknown>;
const record = (value: unknown): Json => (value && typeof value === "object" ? value as Json : {});
const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

interface Turn {
  listener: EngineListener;
  answer: AnswerText;
  resolve(outcome: EngineOutcome): void;
  interrupted: boolean;
  /** Tools of the engine itself; the commander's own report themselves. */
  tools: Set<string>;
  context: number;
  output: number;
  rateLimit: Json | null;
}

class ClaudeSession implements EngineSession {
  closed = false;
  private turn: Turn | null = null;
  private stdout = "";
  private stderr = "";
  private readonly exited: Promise<void>;
  private interrupting: (() => void) | null = null;

  constructor(private readonly child: ChildProcessWithoutNullStreams, private readonly scratch: string) {
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.read(chunk));
    child.stderr.on("data", (chunk: string) => { this.stderr = (this.stderr + chunk).slice(-STDERR_KEEP); });
    child.stdin.on("error", () => undefined);
    this.exited = new Promise((resolve) => child.once("close", () => {
      this.closed = true;
      this.end({ kind: "failed", failure: this.failureFrom(null, "Claude stopped before the answer was complete.", "interrupted"), contextTokens: 0 });
      // A virus scanner may still hold it on Windows; what stays behind is harmless.
      void rm(this.scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
      resolve();
    }));
  }

  send(message: string, listener: EngineListener): Promise<EngineOutcome> {
    if (this.turn) throw new Error("Claude answers one question at a time.");
    if (this.closed) {
      return Promise.resolve({ kind: "failed", failure: this.failureFrom(null, "Claude had stopped.", "interrupted"), contextTokens: 0 });
    }
    return new Promise((resolve) => {
      this.turn = { listener, answer: new AnswerText(listener), resolve, interrupted: false, tools: new Set(), context: 0, output: 0, rateLimit: null };
      this.write({ type: "user", message: { role: "user", content: [{ type: "text", text: message }] }, parent_tool_use_id: null, session_id: "" });
    });
  }

  async interrupt(): Promise<void> {
    if (!this.turn || this.closed) return;
    this.turn.interrupted = true;
    const answered = new Promise<void>((resolve) => { this.interrupting = resolve; });
    this.write({ type: "control_request", request_id: `interrupt-${Date.now()}`, request: { subtype: "interrupt" } });
    await Promise.race([answered, this.exited]);
  }

  async close(): Promise<void> {
    if (!this.closed) {
      this.child.stdin.end();
      if (process.platform === "win32" && this.child.pid) await killWindowsProcessTree(this.child.pid);
      else this.child.kill("SIGKILL");
    }
    await this.exited;
  }

  private write(line: unknown): void {
    if (!this.child.stdin.writable) return;
    this.child.stdin.write(`${JSON.stringify(line)}\n`);
  }

  private read(chunk: string): void {
    this.stdout += chunk;
    let index: number;
    while ((index = this.stdout.indexOf("\n")) >= 0) {
      const line = this.stdout.slice(0, index).trim();
      this.stdout = this.stdout.slice(index + 1);
      if (!line) continue;
      let event: Json;
      try {
        event = record(JSON.parse(line));
      } catch {
        // A sign-in prompt can come as plain text; it helps to tell why the answer failed.
        this.stderr = (this.stderr + line + "\n").slice(-STDERR_KEEP);
        continue;
      }
      this.handle(event);
    }
  }

  private handle(event: Json): void {
    if (event.type === "control_response") {
      this.interrupting?.();
      this.interrupting = null;
      return;
    }
    const turn = this.turn;
    if (!turn) return;
    if (event.type === "rate_limit_event") turn.rateLimit = record(event.rate_limit_info ?? event);
    else if (event.type === "stream_event") this.streamEvent(turn, record(event.event));
    else if (event.type === "user" || event.type === "assistant") {
      // A tool's result: in a user message for tools that run here, in the assistant's own message for those that run at Anthropic.
      for (const block of Array.isArray(record(event.message).content) ? record(event.message).content as unknown[] : []) {
        const id = record(block).tool_use_id;
        if (typeof id !== "string" || !turn.tools.delete(id)) continue;
        turn.listener.toolFinished(id, record(block).is_error !== true && !record(record(block).content).error_code);
      }
    } else if (event.type === "result") this.result(turn, event);
  }

  private streamEvent(turn: Turn, event: Json): void {
    if (event.type === "message_start") {
      const usage = record(record(event.message).usage);
      turn.context = number(usage.input_tokens) + number(usage.cache_read_input_tokens) + number(usage.cache_creation_input_tokens);
      turn.output = 0;
    } else if (event.type === "message_delta") {
      turn.output = number(record(event.usage).output_tokens) || turn.output;
      turn.answer.release();
    } else if (event.type === "content_block_start") {
      const block = record(event.content_block);
      if (block.type === "text") turn.answer.begin();
      else if ((block.type === "tool_use" || block.type === "server_tool_use") && typeof block.id === "string" && typeof block.name === "string") {
        turn.answer.drop();
        // The only tool of its own; whatever else it tries is a slip it corrects itself.
        if (block.name !== "WebSearch") return;
        turn.tools.add(block.id);
        turn.listener.toolStarted(block.id, block.name);
      }
    } else if (event.type === "content_block_delta") {
      const delta = record(event.delta);
      if (delta.type === "text_delta" && typeof delta.text === "string") turn.answer.write(delta.text);
    }
  }

  private result(turn: Turn, result: Json): void {
    const usage = record(result.usage);
    const contextTokens = turn.context + turn.output
      || number(usage.input_tokens) + number(usage.cache_read_input_tokens) + number(usage.cache_creation_input_tokens) + number(usage.output_tokens);
    if (result.subtype === "success" && result.is_error !== true) {
      turn.answer.release();
      this.end({ kind: "done", failure: null, contextTokens });
    } else if (turn.interrupted || result.terminal_reason === "aborted_streaming") this.end({ kind: "interrupted", failure: null, contextTokens });
    else this.end({ kind: "failed", failure: this.failureFrom(result, null, "failed"), contextTokens });
  }

  private end(outcome: EngineOutcome): void {
    const turn = this.turn;
    if (!turn) return;
    this.turn = null;
    for (const id of turn.tools) turn.listener.toolFinished(id, false);
    turn.resolve(outcome);
  }

  /** One sentence for people, with the right code for a sign-in or a used-up plan. */
  private failureFrom(result: Json | null, fallback: string | null, code: "failed" | "interrupted"): CommanderFailure {
    const failure = (failureCode: CommanderFailure["code"], message: string, retryAt: string | null = null): CommanderFailure =>
      ({ code: failureCode, engine: "claude", message, retryAt });
    const stderr = this.stderr;
    if (detectClaudeLoginRequired({ parsed: result, stdout: "", stderr }).requiresLogin) return failure("signed_out", SIGNED_OUT);
    const limit = this.turn?.rateLimit ?? null;
    if (limit?.status === "rejected" || isClaudeProviderQuotaError({ parsed: result, stderr })) {
      const resetsAt = number(limit?.resetsAt);
      const retryAt = resetsAt ? new Date(resetsAt < 1e12 ? resetsAt * 1000 : resetsAt) : extractClaudeRetryNotBefore({ parsed: result, stderr });
      return failure("limit_reached", "The Claude plan's limit is used up for now.", retryAt?.toISOString() ?? null);
    }
    if (result && isClaudeMaxTurnsResult(result)) return failure("failed", "It took too many steps and stopped. Ask for it in smaller parts.");
    if (fallback) return failure(code, fallback);
    const errors = Array.isArray(result?.errors) ? (result.errors as unknown[]).filter((value) => typeof value === "string") as string[] : [];
    const detail = (typeof result?.result === "string" && result.result.trim()) || errors[0] || "";
    return failure(code, detail ? `Claude could not answer: ${detail.trim().slice(0, 200)}` : "Claude could not answer.");
  }
}

/** Claude Code on the sign-in this computer already has, one process per session. */
export function createClaudeEngine(options: { env?: NodeJS.ProcessEnv } = {}): Engine {
  const base = () => options.env ?? process.env;
  return {
    id: "claude",
    name: "Claude",
    models: { quick: LEVELS.quick.name, balanced: LEVELS.balanced.name, thorough: LEVELS.thorough.name },
    installed: () => resolveHostClaudeExecutable({ env: base() }) !== null,
    async open(engineOptions: EngineOptions): Promise<EngineSession> {
      const failed = (code: CommanderFailure["code"], message: string) => new EngineFailure({ code, engine: "claude", message, retryAt: null });
      if (!resolveHostClaudeExecutable({ env: base() })) throw failed("not_installed", "Claude Code is not on this computer.");
      const folderError = windowsWorkingFolderError(engineOptions.folder);
      if (folderError) throw failed("failed", folderError.message);
      // The instructions and the tools' address go in files; the secret stays in the environment, so no file or command line holds it.
      const scratch = await mkdtemp(path.join(os.tmpdir(), "wispos-commander-"));
      const files = { systemPrompt: path.join(scratch, "system.md"), mcpConfig: path.join(scratch, "mcp.json") };
      await writeFile(files.systemPrompt, engineOptions.instructions, "utf8");
      await writeFile(files.mcpConfig, JSON.stringify({
        mcpServers: { wispos: { type: "http", url: engineOptions.tools.url, headers: { Authorization: "Bearer ${WISPOS_COMMANDER_TOKEN}" } } },
      }), "utf8");
      const env = claudeEnvironment(base(), engineOptions.tools.token);
      const command = resolveHostClaudeCommand(claudeArguments(engineOptions.level, files), { env });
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
        await rm(scratch, { recursive: true, force: true });
        const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
        throw failed(missing ? "not_installed" : "failed", missing ? "Claude Code is not on this computer." : "Claude Code could not be started.");
      }
      child.on("error", () => undefined);
      return new ClaudeSession(child, scratch);
    },
  };
}
