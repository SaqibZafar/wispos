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

// The same triples the `@openai/codex` launcher uses for its platform packages.
const CODEX_TARGET_TRIPLES: Record<string, string> = {
  "linux-x64": "x86_64-unknown-linux-musl",
  "linux-arm64": "aarch64-unknown-linux-musl",
  "darwin-x64": "x86_64-apple-darwin",
  "darwin-arm64": "aarch64-apple-darwin",
  "win32-x64": "x86_64-pc-windows-msvc",
  "win32-arm64": "aarch64-pc-windows-msvc",
};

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

/**
 * The bridge's bundled Codex: the native binary its `bin/codex.js` launcher
 * would start, else that launcher itself.
 */
function bundledCodexExecutable(options: HostCliOptions): string | null {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  try {
    const acpRequire = createRequire(
      createRequire(options.from ?? import.meta.url).resolve("@agentclientprotocol/codex-acp/package.json"),
    );
    const codexPackage = acpRequire.resolve("@openai/codex/package.json");
    const triple = CODEX_TARGET_TRIPLES[`${platform}-${arch}`];
    if (triple) {
      try {
        const platformPackage = createRequire(codexPackage).resolve(`@openai/codex-${platform}-${arch}/package.json`);
        const binary = path.join(path.dirname(platformPackage), "vendor", triple, "bin", platform === "win32" ? "codex.exe" : "codex");
        if (fs.existsSync(binary)) return binary;
      } catch {
        // the platform package is missing; the launcher reports that itself
      }
    }
    return path.join(path.dirname(codexPackage), "bin", "codex.js");
  } catch {
    return null;
  }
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
 * The Codex the ACP bridge runs on this computer: CODEX_PATH, else the
 * bridge's bundled Codex, else `codex` on PATH. All of them read the same
 * login as the person's own CLI. Synchronous so callers spawn in the same tick.
 */
export function resolveHostCodexCommand(args: string[], options: HostCliOptions = {}): HostCliCommand {
  const env = options.env ?? process.env;
  const executable = env.CODEX_PATH?.trim()
    || bundledCodexExecutable(options)
    || findOnPath("codex", env)
    || "codex";
  return hostCliCommand(executable, args, options);
}

export interface CodexHostAccount {
  signedIn: boolean;
  method: "subscription" | "api_key" | "other" | null;
  /** Never log it. */
  email: string | null;
  /** The raw plan type, such as "plus". */
  planType: string | null;
}

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Reads the result of the app-server `account/read` request. Null when it is not that result. */
export function readCodexHostAccount(result: unknown): CodexHostAccount | null {
  if (!result || typeof result !== "object" || !("account" in result)) return null;
  const account = (result as { account: unknown }).account;
  if (account === null) return { signedIn: false, method: null, email: null, planType: null };
  if (typeof account !== "object") return null;
  const value = account as Record<string, unknown>;
  return {
    signedIn: true,
    method: value.type === "chatgpt" ? "subscription" : value.type === "apiKey" ? "api_key" : "other",
    email: nonEmpty(value.email),
    planType: nonEmpty(value.planType),
  };
}
