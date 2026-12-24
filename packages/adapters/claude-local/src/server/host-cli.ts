import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { commandPathCandidates } from "@paperclipai/adapter-utils/server-utils";

/** How to start a CLI on this computer without a shell. */
export interface HostCliCommand {
  command: string;
  args: string[];
  /** Set for the cmd.exe wrapper around a .cmd shim: its command line is already quoted. */
  windowsVerbatimArguments?: boolean;
}

export interface HostCliOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  arch?: string;
  execPath?: string;
  /** Where package resolution starts; tests point it into an npm-style tree. */
  from?: string | URL;
}

function quoteForCmd(arg: string) {
  if (!arg.length) return '""';
  const escaped = arg.replace(/"/g, '""');
  return /[\s"&<>|^()]/.test(escaped) ? `"${escaped}"` : escaped;
}

/**
 * A script runs through Node, and on Windows a .cmd shim through cmd.exe:
 * spawning either directly fails (ENOENT, EINVAL).
 */
export function hostCliCommand(executable: string, args: string[], options: HostCliOptions = {}): HostCliCommand {
  if (/\.[cm]?js$/i.test(executable)) {
    return { command: options.execPath ?? process.execPath, args: [executable, ...args] };
  }
  if ((options.platform ?? process.platform) === "win32" && /\.(cmd|bat)$/i.test(executable)) {
    const env = options.env ?? process.env;
    const commandLine = [executable, ...args].map(quoteForCmd).join(" ");
    return {
      command: path.win32.join(env.SystemRoot || "C:\\Windows", "System32", "cmd.exe"),
      args: ["/d", "/s", "/c", `"${commandLine}"`],
      windowsVerbatimArguments: true,
    };
  }
  return { command: executable, args };
}

function isMuslLibc() {
  const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined;
  return !report?.header?.glibcVersionRuntime;
}

/** The native binary the bridge's SDK ships, found the way `claudeCliPath()` in the bridge finds it. */
function bundledClaudeExecutable(options: HostCliOptions): string | null {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  try {
    const acpRequire = createRequire(
      createRequire(options.from ?? import.meta.url).resolve("@agentclientprotocol/claude-agent-acp/package.json"),
    );
    const sdkRequire = createRequire(acpRequire.resolve("@anthropic-ai/claude-agent-sdk"));
    const base = `@anthropic-ai/claude-agent-sdk-${platform}-${arch}`;
    const variants = platform === "linux" ? (isMuslLibc() ? [`${base}-musl`, base] : [base, `${base}-musl`]) : [base];
    for (const variant of variants) {
      try {
        return sdkRequire.resolve(`${variant}/claude${platform === "win32" ? ".exe" : ""}`);
      } catch {
        // try the next variant
      }
    }
  } catch {
    // the bridge or its SDK is not installed
  }
  return null;
}

/** The first match on PATH, with the shared resolver's PATHEXT rules so a .cmd shim counts. */
function findOnPath(command: string, env: NodeJS.ProcessEnv): string | null {
  for (const dir of (env.PATH ?? env.Path ?? "").split(path.delimiter).filter(Boolean)) {
    const found = commandPathCandidates(dir, command, { env }).find((candidate) => fs.existsSync(candidate));
    if (found) return found;
  }
  return null;
}

/**
 * The Claude Code the ACP bridge runs on this computer: CLAUDE_CODE_EXECUTABLE,
 * else the SDK's bundled binary, else `claude` on PATH. All of them read the
 * same login as the person's own CLI. Synchronous so callers spawn in the same tick.
 */
export function resolveHostClaudeCommand(args: string[], options: HostCliOptions = {}): HostCliCommand {
  return hostCliCommand(resolveHostClaudeExecutable(options) ?? "claude", args, options);
}

/** The file behind `resolveHostClaudeCommand`, or null when this computer has no Claude Code. */
export function resolveHostClaudeExecutable(options: HostCliOptions = {}): string | null {
  const env = options.env ?? process.env;
  return env.CLAUDE_CODE_EXECUTABLE?.trim() || bundledClaudeExecutable(options) || findOnPath("claude", env);
}

export interface ClaudeHostAuthStatus {
  loggedIn: boolean;
  method: "subscription" | "api_key" | "other" | null;
  /** E-mail address, else organisation. Never log it. */
  account: string | null;
  /** The raw subscription type, such as "max". */
  plan: string | null;
}

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Reads the JSON that `claude auth status` prints. Null when it is not that JSON. */
export function parseClaudeAuthStatus(stdout: string): ClaudeHostAuthStatus | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || typeof (parsed as Record<string, unknown>).loggedIn !== "boolean") return null;
  const status = parsed as Record<string, unknown>;
  if (status.loggedIn !== true) return { loggedIn: false, method: null, account: null, plan: null };
  const authMethod = nonEmpty(status.authMethod)?.toLowerCase() ?? null;
  return {
    loggedIn: true,
    method: authMethod === "claude.ai" || authMethod === "oauth_token" ? "subscription"
      : authMethod === "console" || authMethod === "api_key" || authMethod === "apikey" ? "api_key" : "other",
    account: nonEmpty(status.email) ?? nonEmpty(status.orgName),
    plan: nonEmpty(status.subscriptionType),
  };
}

function stripAnsi(text: string) {
  return text.replace(/\u001B\][^\u0007]*(?:\u0007|\u001B\\)/g, "").replace(/\u001B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, "");
}

/** The page `claude auth login` asks the person to open, once its line is complete. */
export function parseClaudeLoginUrl(output: string): string | null {
  return stripAnsi(output).match(/https:\/\/[^\s"'<>]+(?=\s)/)?.[0] ?? null;
}

/** The reason `claude auth login` gives when it refuses a code, such as "Couldn't log in: ...". */
export function parseClaudeLoginError(stderr: string): string | null {
  const line = stripAnsi(stderr).split(/\r?\n/).map((value) => value.trim()).find((value) => /^couldn.?t log in/i.test(value));
  return line ? line.slice(0, 300) : null;
}
