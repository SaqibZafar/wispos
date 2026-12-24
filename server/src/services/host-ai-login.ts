import { spawn as spawnProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { agents, environments, type Db } from "@paperclipai/db";
import { withoutServerEnvironmentMarker } from "@paperclipai/adapter-utils/remote-command-environment";
import {
  parseClaudeAuthStatus,
  parseClaudeLoginError,
  parseClaudeLoginUrl,
  resolveHostClaudeCommand,
  type HostCliCommand,
} from "@paperclipai/adapter-claude-local/server";
import {
  CodexRpcClient,
  evaluateCodexCredentialReadiness,
  readCodexHostAccount,
  resolveHostCodexCommand,
} from "@paperclipai/adapter-codex-local/server";
import {
  HOST_AI_LOGIN_ADAPTER_TYPES,
  type HostAiLoginAdapterType,
  type HostAiLoginSignIn,
  type HostAiLoginStatus,
} from "@paperclipai/shared";
import { logger } from "../middleware/logger.js";
import { instanceSettingsService } from "./instance-settings.js";

/**
 * The Claude Code and Codex sign-ins already on the PC that runs WispOS
 * (native Windows only, see supportsHostAiLogin). Agents without an AI
 * connection run on them. This service reads their state and drives each
 * CLI's own sign-in; it never reads, copies or refreshes a token itself.
 */

const STATUS_TTL_MS = 15_000;
// Only long enough to share simultaneous checks: the person may be signing in with the CLI itself.
const SIGNED_OUT_TTL_MS = 2_000;
const STATUS_TIMEOUT_MS = 15_000;
const START_WAIT_MS = 15_000;
const ATTEMPT_LIMIT_MS = 10 * 60_000;
const EXIT_GRACE_MS = 2_000;
const MAX_OUTPUT_CHARS = 64 * 1024;

const CLI_NAMES: Record<HostAiLoginAdapterType, string> = { claude_local: "Claude Code", codex_local: "Codex" };

type StatusCore = Omit<HostAiLoginStatus, "adapterType" | "signIn">;
type SpawnOptions = {
  env: NodeJS.ProcessEnv;
  stdio: "pipe";
  windowsHide: true;
  windowsVerbatimArguments?: boolean;
};

export interface HostAiLoginDeps {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  now: () => number;
  spawn: (command: string, args: string[], options: SpawnOptions) => ChildProcessWithoutNullStreams;
  resolveCommand: (adapterType: HostAiLoginAdapterType, args: string[]) => HostCliCommand;
  openBrowser: (url: string) => void;
  /** Whether Codex keeps its sign-in in a file agents can use, and the Codex home that holds it. */
  codexSignInFile: () => Promise<{ usable: boolean; home: string }>;
  /** Runs once the PC is signed in after being signed out: a sign-in WispOS started, or one made with the CLI. */
  onSignedIn?: (adapterType: HostAiLoginAdapterType) => Promise<void>;
}

const CODEX_CREDENTIAL_STORE_NOTICE = "Codex on this PC keeps its sign-in in the Windows credential store, where agents cannot use it.";

/** What to change when Codex keeps its sign-in in the Windows credential store, where agents cannot use it. */
export function codexCredentialStoreAdvice(codexHome: string) {
  return `${CODEX_CREDENTIAL_STORE_NOTICE} Put cli_auth_credentials_store = "file" in ${path.join(codexHome, "config.toml")}, sign in to Codex again, then retry.`;
}

/** Codex is signed in on this PC, but in the Windows credential store, so agents cannot use the sign-in. */
export function isCodexSignInOutOfReach(status: Pick<HostAiLoginStatus, "signedIn" | "error">) {
  return status.signedIn === null && Boolean(status.error?.startsWith(CODEX_CREDENTIAL_STORE_NOTICE));
}

export interface HostAiLoginService {
  status(adapterType: HostAiLoginAdapterType): Promise<HostAiLoginStatus>;
  start(adapterType: HostAiLoginAdapterType): Promise<HostAiLoginStatus>;
  submitCode(adapterType: HostAiLoginAdapterType, code: string): Promise<HostAiLoginStatus>;
  cancel(adapterType: HostAiLoginAdapterType): Promise<HostAiLoginStatus>;
  stop(): Promise<void>;
}

/** No sign-in is waiting for a code. */
export class HostAiLoginConflictError extends Error {}

function systemExecutable(env: NodeJS.ProcessEnv, name: string) {
  return path.win32.join(env.SystemRoot || "C:\\Windows", "System32", name);
}

/** Opens the default browser without a shell. Callers pass only a vetted https URL. */
function openWindowsBrowser(env: NodeJS.ProcessEnv, url: string) {
  const child = spawnProcess(systemExecutable(env, "rundll32.exe"), ["url.dll,FileProtocolHandler", url], {
    detached: true, stdio: "ignore", windowsHide: true, shell: false,
  });
  child.once("error", () => logger.warn("Could not open the browser for the Codex sign-in"));
  child.unref();
}

function isHttpsPageOn(domains: string[], value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return url.protocol === "https:" && domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

/** Codex sign-in pages live on OpenAI's own sites; nothing else is opened. */
export function isTrustedCodexSignInUrl(value: unknown): value is string {
  return isHttpsPageOn(["openai.com", "chatgpt.com"], value);
}

/** The first page on Claude's own sites; the CLI may print other links before it. */
function findClaudeSignInUrl(output: string) {
  return output.split(/(?<=\s)/).map(parseClaudeLoginUrl)
    .find((url) => isHttpsPageOn(["claude.ai", "claude.com", "anthropic.com"], url)) ?? null;
}

/** The plan as people know it: "max" becomes "Max", "max_20x" becomes "Max 20x". */
export function hostAiPlanName(value: string | null): string | null {
  if (!value) return null;
  const words = value.replace(/[_-]+/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : null;
}

const withFullStop = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

const idleSignIn = (): HostAiLoginSignIn => ({ state: "idle", url: null, acceptsCode: false, error: null });

interface Attempt {
  child: ChildProcessWithoutNullStreams | null;
  ended: boolean;
  ready: Promise<void>;
  markReady: () => void;
  timer: NodeJS.Timeout | null;
  writeCode?: (code: string) => void;
  /** Asks the CLI to drop the sign-in before its process ends. */
  cancelInCli?: () => Promise<void>;
}

interface AdapterState {
  generation: number;
  cached: { value: StatusCore; until: number } | null;
  check: Promise<StatusCore> | null;
  signIn: HostAiLoginSignIn;
  attempt: Attempt | null;
  /** Whether the last definite check found a sign-in agents can use; null before the first. */
  lastUsable: boolean | null;
}

export function createHostAiLoginService(overrides: Partial<HostAiLoginDeps> = {}): HostAiLoginService {
  const env = overrides.env ?? process.env;
  const deps: HostAiLoginDeps = {
    platform: process.platform,
    env,
    now: Date.now,
    spawn: (command, args, options) => spawnProcess(command, args, options),
    resolveCommand: (adapterType, args) => adapterType === "claude_local"
      ? resolveHostClaudeCommand(args, { env })
      : resolveHostCodexCommand(args, { env }),
    openBrowser: (url) => openWindowsBrowser(env, url),
    // The same check run preparation makes before an agent starts.
    codexSignInFile: async () => {
      const readiness = await evaluateCodexCredentialReadiness({ env, companyId: undefined, configuredCodexHome: null, configuredApiKey: null });
      return { usable: readiness.ready, home: readiness.sharedSourceHome };
    },
    ...overrides,
  };
  const states = new Map<HostAiLoginAdapterType, AdapterState>(HOST_AI_LOGIN_ADAPTER_TYPES.map((type) => [type, {
    generation: 0, cached: null, check: null, signIn: idleSignIn(), attempt: null, lastUsable: null,
  }]));
  const live = new Set<ChildProcessWithoutNullStreams>();
  let stopped = false;

  const stateOf = (type: HostAiLoginAdapterType) => states.get(type)!;
  const cannotStart = (type: HostAiLoginAdapterType) => `WispOS could not start ${CLI_NAMES[type]} on this PC.`;
  const noAnswer = (type: HostAiLoginAdapterType) => `${CLI_NAMES[type]} on this PC did not answer. Try again.`;
  const unknown = (error: string): StatusCore => ({ signedIn: null, method: null, account: null, plan: null, error });

  function launch(type: HostAiLoginAdapterType, args: string[]) {
    if (stopped) throw new Error("WispOS is shutting down");
    const command = deps.resolveCommand(type, args);
    const child = deps.spawn(command.command, command.args, {
      env: withoutServerEnvironmentMarker(deps.env),
      stdio: "pipe",
      windowsHide: true,
      ...(command.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    });
    live.add(child);
    child.once("close", () => live.delete(child));
    // A pipe can break while the CLI exits; the exit itself is handled elsewhere.
    child.stdin.on("error", () => {});
    return child;
  }

  const hasExited = (child: ChildProcessWithoutNullStreams) => child.exitCode !== null || child.signalCode !== null;

  function waitForClose(child: ChildProcessWithoutNullStreams, ms: number) {
    if (hasExited(child) || child.pid == null) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = () => { clearTimeout(timer); child.off("close", done); resolve(); };
      const timer = setTimeout(done, ms);
      child.once("close", done);
    });
  }

  /** Ends the CLI and everything it started: Windows does not end children with their parent. */
  async function endProcessTree(child: ChildProcessWithoutNullStreams) {
    if (hasExited(child) || child.pid == null) return;
    if (deps.platform !== "win32") {
      child.kill("SIGTERM");
      await waitForClose(child, EXIT_GRACE_MS);
      return;
    }
    await new Promise<void>((resolve) => {
      const taskkill = deps.spawn(systemExecutable(deps.env, "taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], {
        env: deps.env, stdio: "pipe", windowsHide: true,
      });
      taskkill.stdout.resume();
      taskkill.stderr.resume();
      taskkill.once("error", () => resolve());
      taskkill.once("close", () => resolve());
    });
    await waitForClose(child, EXIT_GRACE_MS);
  }

  /** Lets a CLI that exits when its input closes do so, then ends whatever is left. */
  async function closeGently(child: ChildProcessWithoutNullStreams) {
    child.stdin.end();
    await waitForClose(child, EXIT_GRACE_MS);
    await endProcessTree(child);
  }

  async function readClaude(): Promise<StatusCore> {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = launch("claude_local", ["auth", "status"]);
    } catch {
      return unknown(cannotStart("claude_local"));
    }
    let stdout = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { stdout = (stdout + chunk).slice(0, MAX_OUTPUT_CHARS); });
    child.stderr.resume();
    child.stdin.end();
    const outcome = await new Promise<"closed" | "failed" | "timeout">((resolve) => {
      const timer = setTimeout(() => resolve("timeout"), STATUS_TIMEOUT_MS);
      child.once("error", () => { clearTimeout(timer); resolve("failed"); });
      child.once("close", () => { clearTimeout(timer); resolve("closed"); });
    });
    if (outcome === "failed") return unknown(cannotStart("claude_local"));
    if (outcome === "timeout") {
      await endProcessTree(child);
      return unknown(noAnswer("claude_local"));
    }
    // `auth status` prints the same JSON, signed in or not, whatever its exit code.
    const parsed = parseClaudeAuthStatus(stdout.trim());
    if (!parsed) return unknown(noAnswer("claude_local"));
    return {
      signedIn: parsed.loggedIn, method: parsed.method, account: parsed.account,
      plan: hostAiPlanName(parsed.plan), error: null,
    };
  }

  async function readCodex(): Promise<StatusCore> {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = launch("codex_local", ["app-server"]);
    } catch {
      return unknown(cannotStart("codex_local"));
    }
    let spawnFailed = false;
    child.once("error", () => { spawnFailed = true; });
    const rpc = new CodexRpcClient(child);
    try {
      await rpc.initialize();
      const message = await rpc.request("account/read", { refreshToken: false }, STATUS_TIMEOUT_MS);
      const account = readCodexHostAccount(message.result);
      if (!account) return unknown(noAnswer("codex_local"));
      // Agents read the sign-in from auth.json; one kept in the Windows credential store does not reach them.
      if (account.signedIn) {
        const file = await deps.codexSignInFile();
        if (!file.usable) return unknown(codexCredentialStoreAdvice(file.home));
      }
      return {
        signedIn: account.signedIn, method: account.method, account: account.email,
        plan: hostAiPlanName(account.planType), error: null,
      };
    } catch {
      return unknown(spawnFailed ? cannotStart("codex_local") : noAnswer("codex_local"));
    } finally {
      await closeGently(child);
    }
  }

  function invalidate(state: AdapterState) {
    state.generation += 1;
    state.cached = null;
    state.check = null;
  }

  function reportSignedIn(type: HostAiLoginAdapterType) {
    return deps.onSignedIn?.(type).catch((err) => logger.error({ err, adapterType: type }, "Could not recheck agents after the PC sign-in"));
  }

  /**
   * A sign-in made with the CLI in a terminal: the first check that finds it
   * after one that found none reports it once. A sign-in WispOS started is
   * reported when it is confirmed.
   */
  function noticeSignIn(type: HostAiLoginAdapterType, value: StatusCore) {
    const usable = value.signedIn ?? (type === "codex_local" && isCodexSignInOutOfReach(value) ? false : null);
    if (usable === null) return;
    const state = stateOf(type);
    const before = state.lastUsable;
    state.lastUsable = usable;
    if (usable && before === false && !state.attempt && !stopped) void reportSignedIn(type);
  }

  /** One check per adapter at a time; a definite answer is reused briefly. */
  function readStatus(type: HostAiLoginAdapterType): Promise<StatusCore> {
    const state = stateOf(type);
    if (state.cached && state.cached.until > deps.now()) return Promise.resolve(state.cached.value);
    if (state.check) return state.check;
    const generation = state.generation;
    const check: Promise<StatusCore> = (type === "claude_local" ? readClaude() : readCodex()).then((value) => {
      noticeSignIn(type, value);
      if (state.generation === generation && value.signedIn !== null) {
        // While a sign-in waits here the page polls; its end drops the cached answer.
        const ttl = value.signedIn || state.attempt ? STATUS_TTL_MS : SIGNED_OUT_TTL_MS;
        state.cached = { value, until: deps.now() + ttl };
      }
      return value;
    }).finally(() => {
      if (state.check === check) state.check = null;
    });
    state.check = check;
    return check;
  }

  async function snapshot(type: HostAiLoginAdapterType): Promise<HostAiLoginStatus> {
    const core = await readStatus(type);
    return { adapterType: type, ...core, signIn: { ...stateOf(type).signIn } };
  }

  async function endAttempt(type: HostAiLoginAdapterType, attempt: Attempt, signInState: "succeeded" | "failed" | "cancelled", error: string | null) {
    if (attempt.ended) return;
    attempt.ended = true;
    if (attempt.timer) clearTimeout(attempt.timer);
    const state = stateOf(type);
    if (state.attempt === attempt) {
      state.attempt = null;
      state.signIn = { state: signInState, url: null, acceptsCode: false, error };
      invalidate(state);
    }
    attempt.markReady();
    logger.info({ adapterType: type, outcome: signInState }, "PC sign-in ended");
    await attempt.cancelInCli?.().catch(() => {});
    if (attempt.child) await endProcessTree(attempt.child);
  }

  /** The CLI says it finished: only a fresh status check proves the sign-in. */
  async function confirm(type: HostAiLoginAdapterType, attempt: Attempt) {
    invalidate(stateOf(type));
    const status = await readStatus(type);
    await endAttempt(type, attempt, status.signedIn === true ? "succeeded" : "failed",
      status.signedIn === true ? null : status.error ?? `${CLI_NAMES[type]} finished without signing in. Start again.`);
    if (status.signedIn === true) await reportSignedIn(type);
  }

  function setUrl(type: HostAiLoginAdapterType, attempt: Attempt, url: string, acceptsCode: boolean) {
    const state = stateOf(type);
    if (state.attempt !== attempt || attempt.ended) return;
    state.signIn = { ...state.signIn, url, acceptsCode };
    attempt.markReady();
  }

  async function runClaude(attempt: Attempt) {
    const type = "claude_local";
    let child: ChildProcessWithoutNullStreams;
    try {
      child = launch(type, ["auth", "login", "--claudeai"]);
    } catch {
      return endAttempt(type, attempt, "failed", cannotStart(type));
    }
    attempt.child = child;
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout = (stdout + chunk).slice(0, MAX_OUTPUT_CHARS);
      const url = stateOf(type).signIn.url ? null : findClaudeSignInUrl(stdout);
      if (url) setUrl(type, attempt, url, true);
    });
    child.stderr.on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-MAX_OUTPUT_CHARS); });
    attempt.writeCode = (code) => { child.stdin.write(`${code}\n`); };
    const exit = await new Promise<{ code: number | null; failed: boolean }>((resolve) => {
      child.once("error", () => resolve({ code: null, failed: true }));
      child.once("close", (code) => resolve({ code, failed: false }));
    });
    if (attempt.ended) return;
    if (exit.failed) return endAttempt(type, attempt, "failed", cannotStart(type));
    if (exit.code === 0) return confirm(type, attempt);
    const reason = parseClaudeLoginError(stderr);
    return endAttempt(type, attempt, "failed", reason
      ? `${withFullStop(reason)} Start the sign-in again.`
      : "Claude Code stopped before the sign-in finished. Start the sign-in again.");
  }

  async function runCodex(attempt: Attempt) {
    const type = "codex_local";
    let child: ChildProcessWithoutNullStreams;
    try {
      child = launch(type, ["app-server"]);
    } catch {
      return endAttempt(type, attempt, "failed", cannotStart(type));
    }
    attempt.child = child;
    let finish!: (params: Record<string, unknown> | null) => void;
    const finished = new Promise<Record<string, unknown> | null>((resolve) => { finish = resolve; });
    let loginId: string | null = null;
    const rpc = new CodexRpcClient(child, (method, params) => {
      if (method === "account/login/completed" && (params.loginId == null || params.loginId === loginId)) finish(params);
    });
    child.once("close", () => finish(null));
    try {
      await rpc.initialize();
      const started = (await rpc.request("account/login/start", { type: "chatgpt" }, START_WAIT_MS)).result as Record<string, unknown>;
      loginId = typeof started.loginId === "string" ? started.loginId : null;
      if (attempt.ended) return;
      if (!isTrustedCodexSignInUrl(started.authUrl)) {
        return endAttempt(type, attempt, "failed", "Codex offered a sign-in page that is not on openai.com or chatgpt.com, so WispOS did not open it.");
      }
      if (loginId) attempt.cancelInCli = async () => { await rpc.request("account/login/cancel", { loginId }, EXIT_GRACE_MS); };
      setUrl(type, attempt, started.authUrl, false);
      try {
        deps.openBrowser(started.authUrl);
      } catch {
        // The page stays on screen to open by hand.
      }
    } catch {
      if (!attempt.ended) await endAttempt(type, attempt, "failed", "Codex on this PC did not start the sign-in. Try again.");
      return;
    }
    const result = await finished;
    if (attempt.ended) return;
    attempt.cancelInCli = undefined;
    await closeGently(child);
    if (result?.success === true) return confirm(type, attempt);
    const reason = typeof result?.error === "string" && result.error.trim() ? result.error.trim().slice(0, 300) : null;
    return endAttempt(type, attempt, "failed", reason
      ? `Codex could not sign in: ${withFullStop(reason)} Start the sign-in again.`
      : "Codex stopped before the sign-in finished. Start the sign-in again.");
  }

  function beginAttempt(type: HostAiLoginAdapterType): Attempt {
    const state = stateOf(type);
    let markReady!: () => void;
    const ready = new Promise<void>((resolve) => { markReady = resolve; });
    const attempt: Attempt = { child: null, ended: false, ready, markReady, timer: null };
    state.attempt = attempt;
    state.signIn = { state: "running", url: null, acceptsCode: false, error: null };
    invalidate(state);
    attempt.timer = setTimeout(() => {
      void endAttempt(type, attempt, "failed", "The sign-in took longer than 10 minutes. Start it again.");
    }, ATTEMPT_LIMIT_MS);
    attempt.timer.unref?.();
    logger.info({ adapterType: type }, "PC sign-in started");
    const run = type === "claude_local" ? runClaude(attempt) : runCodex(attempt);
    void run.catch(() => endAttempt(type, attempt, "failed", `${CLI_NAMES[type]} stopped before the sign-in finished. Start the sign-in again.`));
    return attempt;
  }

  return {
    status: snapshot,

    async start(type) {
      const attempt = stateOf(type).attempt ?? (stopped ? null : beginAttempt(type));
      if (attempt) {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([attempt.ready, new Promise<void>((resolve) => { timer = setTimeout(resolve, START_WAIT_MS); })]);
        clearTimeout(timer);
      }
      return snapshot(type);
    },

    async submitCode(type, code) {
      const state = stateOf(type);
      const attempt = state.attempt;
      if (!attempt?.writeCode || !state.signIn.acceptsCode || !attempt.child || hasExited(attempt.child)) {
        throw new HostAiLoginConflictError("No sign-in is waiting for a code. Start the sign-in again.");
      }
      attempt.writeCode(code);
      return snapshot(type);
    },

    async cancel(type) {
      const attempt = stateOf(type).attempt;
      if (attempt) await endAttempt(type, attempt, "cancelled", null);
      return snapshot(type);
    },

    async stop() {
      stopped = true;
      await Promise.all(HOST_AI_LOGIN_ADAPTER_TYPES.map((type) => {
        const attempt = stateOf(type).attempt;
        return attempt ? endAttempt(type, attempt, "cancelled", null) : undefined;
      }));
      await Promise.all([...live].map((child) => endProcessTree(child)));
    },
  };
}

let activeHostAiLogin: HostAiLoginService | null = null;

/** The PC sign-in of this server process; null where the deployment does not support it. */
export function getActiveHostAiLogin() {
  return activeHostAiLogin;
}

export function setActiveHostAiLogin(service: HostAiLoginService | null) {
  activeHostAiLogin = service;
}

/** Whether an agent with this default environment runs on this PC: no environment, or the local one. */
export async function agentRunsOnThisPc(db: Db, defaultEnvironmentId: string | null) {
  const environmentId = defaultEnvironmentId ?? (await instanceSettingsService(db).get()).defaultEnvironmentId ?? null;
  if (!environmentId) return true;
  const [environment] = await db.select({ driver: environments.driver }).from(environments).where(eq(environments.id, environmentId));
  return environment?.driver === "local";
}

/** Adapter types of the company's agents that have no AI connection and run on this PC. */
export async function companyHostLoginAdapterTypes(db: Db, companyId: string): Promise<Set<HostAiLoginAdapterType>> {
  const rows = await db.select({
    adapterType: agents.adapterType, defaultEnvironmentId: agents.defaultEnvironmentId, driver: environments.driver,
  })
    .from(agents)
    .leftJoin(environments, eq(environments.id, agents.defaultEnvironmentId))
    .where(and(
      eq(agents.companyId, companyId),
      ne(agents.status, "terminated"),
      inArray(agents.adapterType, [...HOST_AI_LOGIN_ADAPTER_TYPES]),
      isNull(sql`${agents.runtimeConfig}->'aiConnection'`),
    ));
  let instanceDefaultOnThisPc: Promise<boolean> | undefined;
  const types = new Set<HostAiLoginAdapterType>();
  for (const row of rows) {
    const onThisPc = row.defaultEnvironmentId
      ? row.driver === "local"
      : await (instanceDefaultOnThisPc ??= agentRunsOnThisPc(db, null));
    if (onThisPc) types.add(row.adapterType as HostAiLoginAdapterType);
  }
  return types;
}
