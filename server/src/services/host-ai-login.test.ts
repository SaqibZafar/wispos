import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { logger } from "../middleware/logger.js";
import {
  codexCredentialStoreAdvice,
  createHostAiLoginService,
  hostAiPlanName,
  isCodexSignInOutOfReach,
  HostAiLoginConflictError,
  isTrustedCodexSignInUrl,
  type HostAiLoginDeps,
} from "./host-ai-login.js";

const CLAUDE_URL = "https://claude.ai/oauth/authorize?code=true&state=fixture";
const CODEX_URL = "https://auth.openai.com/oauth/authorize?state=fixture";
const EMAIL = "person@example.test";

type FakeChild = ChildProcessWithoutNullStreams & {
  stdout: PassThrough; stderr: PassThrough; finish: (code: number | null) => void; input: string[];
};

let nextPid = 100;
function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  const stdin = new PassThrough();
  child.input = [];
  stdin.on("data", (chunk: Buffer) => child.input.push(chunk.toString("utf8")));
  Object.assign(child, {
    pid: nextPid++, exitCode: null, signalCode: null,
    stdin, stdout: new PassThrough(), stderr: new PassThrough(),
    kill: vi.fn(() => { child.finish(null); return true; }),
  });
  child.finish = (code) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    Object.assign(child, code === null ? { signalCode: "SIGKILL" } : { exitCode: code });
    setImmediate(() => child.emit("close", code));
  };
  return child;
}

/** Fake Claude Code and Codex CLIs on a pretend Windows PC. */
function fakePc(options: { codexAuthUrl?: string; claudeNotice?: string; onSignedIn?: HostAiLoginDeps["onSignedIn"] } = {}) {
  const pc = {
    claudeSignedIn: false,
    codexSignedIn: false,
    /** Claude ends `auth login` with success but leaves the PC signed out. */
    claudeLoginLies: false,
    /** Codex keeps its sign-in in auth.json, where agents read it; false: in the Windows credential store. */
    codexSignInInFile: true,
    spawned: [] as Array<{ command: string; args: string[] }>,
    children: new Map<number, FakeChild>(),
    claudeLogin: null as FakeChild | null,
    codexLogin: null as FakeChild | null,
    opened: [] as string[],
  };
  const spawn: HostAiLoginDeps["spawn"] = (command, args) => {
    pc.spawned.push({ command, args });
    const child = fakeChild();
    pc.children.set(child.pid!, child);
    if (command.endsWith("taskkill.exe")) {
      pc.children.get(Number(args[1]))?.finish(null);
      child.finish(0);
    } else if (command === "claude.exe" && args.join(" ") === "auth status") {
      setImmediate(() => {
        child.stdout.write(JSON.stringify(pc.claudeSignedIn
          ? { loggedIn: true, authMethod: "claude.ai", email: EMAIL, subscriptionType: "max" }
          : { loggedIn: false, authMethod: "none" }));
        child.finish(pc.claudeSignedIn ? 0 : 1);
      });
    } else if (command === "claude.exe") {
      pc.claudeLogin = child;
      setImmediate(() => child.stdout.write(`${options.claudeNotice ?? ""}Opening browser to sign in…\nIf the browser didn't open, visit:\n${CLAUDE_URL}\nPaste code here if prompted > `));
      child.stdin.on("data", (chunk: Buffer) => {
        if (chunk.toString("utf8").trim() === "good-code") {
          if (!pc.claudeLoginLies) pc.claudeSignedIn = true;
          child.finish(0);
        } else {
          child.stderr.write("Couldn't log in: Invalid code\n");
          child.finish(1);
        }
      });
    } else if (command === "codex.exe") {
      let buffer = "";
      child.stdin.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf8");
        let newline: number;
        while ((newline = buffer.indexOf("\n")) >= 0) {
          const message = JSON.parse(buffer.slice(0, newline)) as { id?: number; method: string };
          buffer = buffer.slice(newline + 1);
          if (message.id == null) continue;
          const result = message.method === "account/read"
            ? { account: pc.codexSignedIn ? { type: "chatgpt", email: EMAIL, planType: "plus" } : null, requiresOpenaiAuth: true }
            : message.method === "account/login/start"
              ? { type: "chatgpt", loginId: "login-1", authUrl: options.codexAuthUrl ?? CODEX_URL }
              : {};
          if (message.method === "account/login/start") pc.codexLogin = child;
          setImmediate(() => child.stdout.write(`${JSON.stringify({ id: message.id, result })}\n`));
        }
      });
      child.stdin.on("end", () => child.finish(0));
    }
    return child;
  };
  const service = createHostAiLoginService({
    platform: "win32",
    env: { SystemRoot: "C:\\Windows" },
    now: () => clock,
    spawn,
    resolveCommand: (type, args) => ({ command: type === "claude_local" ? "claude.exe" : "codex.exe", args }),
    openBrowser: (url) => { pc.opened.push(url); },
    codexSignInFile: async () => ({ usable: pc.codexSignedIn && pc.codexSignInInFile, home: "C:\\Users\\person\\.codex" }),
    onSignedIn: options.onSignedIn,
  });
  const count = (command: string, args: string) =>
    pc.spawned.filter((entry) => entry.command === command && entry.args.join(" ") === args).length;
  const completeCodexLogin = (params: Record<string, unknown>) =>
    pc.codexLogin!.stdout.write(`${JSON.stringify({ method: "account/login/completed", params: { loginId: "login-1", ...params } })}\n`);
  return { pc, service, count, completeCodexLogin };
}

let clock = 1_000_000;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  clock = 1_000_000;
});

describe("PC sign-in status", () => {
  it("reads Claude's own auth status, shares one check and keeps a good answer briefly", async () => {
    const { pc, service, count } = fakePc();
    pc.claudeSignedIn = true;
    const [first, second] = await Promise.all([service.status("claude_local"), service.status("claude_local")]);
    expect(first).toEqual({
      adapterType: "claude_local", signedIn: true, method: "subscription", account: EMAIL, plan: "Max", error: null,
      signIn: { state: "idle", url: null, acceptsCode: false, error: null },
    });
    expect(second).toEqual(first);
    await service.status("claude_local");
    expect(count("claude.exe", "auth status")).toBe(1);
    clock += 15_001;
    pc.claudeSignedIn = false;
    expect(await service.status("claude_local")).toMatchObject({ signedIn: false, account: null, plan: null });
    expect(count("claude.exe", "auth status")).toBe(2);
  });

  it("notices within seconds that the person signed in with the CLI itself", async () => {
    const { pc, service, count } = fakePc();
    const [signedOut] = await Promise.all([service.status("claude_local"), service.status("claude_local")]);
    expect(signedOut.signedIn).toBe(false);
    expect(count("claude.exe", "auth status")).toBe(1);
    pc.claudeSignedIn = true;
    clock += 3_000;
    expect((await service.status("claude_local")).signedIn).toBe(true);
  });

  it("does not ask the CLI again at every poll while a sign-in waits for the person", async () => {
    const { service, count } = fakePc();
    await service.start("claude_local");
    clock += 3_000;
    await service.status("claude_local");
    expect(count("claude.exe", "auth status")).toBe(1);
  });

  it("says plainly when the CLI cannot be started", async () => {
    const service = createHostAiLoginService({
      platform: "win32", env: {},
      resolveCommand: (_type, args) => ({ command: "claude.exe", args }),
      spawn: () => {
        const child = fakeChild();
        setImmediate(() => child.emit("error", Object.assign(new Error("spawn claude.exe ENOENT"), { code: "ENOENT" })));
        return child;
      },
    });
    expect(await service.status("claude_local")).toMatchObject({
      signedIn: null, error: "WispOS could not start Claude Code on this PC.",
    });
  });

  it("reads Codex's account and plan from its app-server", async () => {
    const { pc, service, count } = fakePc();
    pc.codexSignedIn = true;
    expect(await service.status("codex_local")).toMatchObject({
      signedIn: true, method: "subscription", account: EMAIL, plan: "Plus", error: null,
    });
    expect(count("codex.exe", "app-server")).toBe(1);
  });

  it("does not call a Codex sign-in in the Windows credential store usable, and says what to change", async () => {
    const { pc, service } = fakePc();
    pc.codexSignedIn = true;
    pc.codexSignInInFile = false;
    const status = await service.status("codex_local");
    expect(status).toMatchObject({ signedIn: null, account: null });
    expect(status.error).toBe(codexCredentialStoreAdvice("C:\\Users\\person\\.codex"));
    expect(status.error).toContain('cli_auth_credentials_store = "file"');
    expect(isCodexSignInOutOfReach(status)).toBe(true);
    expect(isCodexSignInOutOfReach({ signedIn: null, error: "Codex on this PC did not answer. Try again." })).toBe(false);
  });
});

describe("a sign-in made with the CLI in a terminal", () => {
  it("rechecks waiting agents once when a check finds the PC signed in after it found it signed out", async () => {
    const onSignedIn = vi.fn(async () => {});
    const { pc, service } = fakePc({ onSignedIn });
    expect((await service.status("claude_local")).signedIn).toBe(false);
    pc.claudeSignedIn = true;
    clock += 3_000;
    expect((await service.status("claude_local")).signedIn).toBe(true);
    clock += 16_000;
    await service.status("claude_local");
    await vi.waitFor(() => expect(onSignedIn).toHaveBeenCalledExactlyOnceWith("claude_local"));
  });

  it("does not report a PC that was already signed in when WispOS started", async () => {
    const onSignedIn = vi.fn(async () => {});
    const { pc, service } = fakePc({ onSignedIn });
    pc.claudeSignedIn = true;
    await service.status("claude_local");
    clock += 16_000;
    await service.status("claude_local");
    await new Promise((resolve) => setImmediate(resolve));
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  it("reports a WispOS sign-in after a signed-out check only once", async () => {
    const onSignedIn = vi.fn(async () => {});
    const { service } = fakePc({ onSignedIn });
    await service.status("claude_local");
    await service.start("claude_local");
    await service.submitCode("claude_local", "good-code");
    await vi.waitFor(async () => expect((await service.status("claude_local")).signIn.state).toBe("succeeded"));
    clock += 16_000;
    await service.status("claude_local");
    expect(onSignedIn).toHaveBeenCalledExactlyOnceWith("claude_local");
  });

  it("rechecks once Codex moves its sign-in from the credential store into a file", async () => {
    const onSignedIn = vi.fn(async () => {});
    const { pc, service } = fakePc({ onSignedIn });
    pc.codexSignedIn = true;
    pc.codexSignInInFile = false;
    expect((await service.status("codex_local")).signedIn).toBeNull();
    pc.codexSignInInFile = true;
    expect((await service.status("codex_local")).signedIn).toBe(true);
    await vi.waitFor(() => expect(onSignedIn).toHaveBeenCalledExactlyOnceWith("codex_local"));
  });
});

describe("Claude sign-in on this PC", () => {
  it("shows the page, takes the code and confirms success with a fresh status check", async () => {
    const { pc, service, count } = fakePc();
    const info = vi.spyOn(logger, "info");
    const started = await service.start("claude_local");
    expect(started.signIn).toEqual({ state: "running", url: CLAUDE_URL, acceptsCode: true, error: null });
    expect((await service.start("claude_local")).signIn.state).toBe("running");
    expect(count("claude.exe", "auth login --claudeai")).toBe(1);

    await service.submitCode("claude_local", "good-code");
    await vi.waitFor(async () => expect((await service.status("claude_local")).signIn.state).toBe("succeeded"));
    expect(await service.status("claude_local")).toMatchObject({ signedIn: true, account: EMAIL });
    expect(pc.claudeSignedIn).toBe(true);
    expect(JSON.stringify(info.mock.calls)).not.toMatch(/claude\.ai\/oauth|good-code|person@example/);
  });

  it("offers only a page on Claude's own sites, whatever else the CLI prints", async () => {
    const { service } = fakePc({ claudeNotice: "What is new: https://example.org/news and https://claude.ai.example.org/x\n" });
    expect((await service.start("claude_local")).signIn.url).toBe(CLAUDE_URL);
  });

  it("reports the finished sign-in once, and stays successful when that report fails", async () => {
    const onSignedIn = vi.fn(async () => { throw new Error("database is away"); });
    const { service } = fakePc({ onSignedIn });
    await service.start("claude_local");
    expect(onSignedIn).not.toHaveBeenCalled();
    await service.submitCode("claude_local", "good-code");
    await vi.waitFor(() => expect(onSignedIn).toHaveBeenCalledExactlyOnceWith("claude_local"));
    expect((await service.status("claude_local")).signIn.state).toBe("succeeded");
  });

  it("reports nothing when the sign-in fails", async () => {
    const onSignedIn = vi.fn(async () => {});
    const { service } = fakePc({ onSignedIn });
    await service.start("claude_local");
    await service.submitCode("claude_local", "wrong-code");
    await vi.waitFor(async () => expect((await service.status("claude_local")).signIn.state).toBe("failed"));
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  it("reports a refused code plainly so the person can start again", async () => {
    const { service } = fakePc();
    await service.start("claude_local");
    await service.submitCode("claude_local", "wrong-code");
    await vi.waitFor(async () => expect((await service.status("claude_local")).signIn).toEqual({
      state: "failed", url: null, acceptsCode: false, error: "Couldn't log in: Invalid code. Start the sign-in again.",
    }));
    expect((await service.start("claude_local")).signIn.state).toBe("running");
  });

  it("never assumes success when the CLI exits cleanly but the PC is still signed out", async () => {
    const { pc, service } = fakePc();
    pc.claudeLoginLies = true;
    await service.start("claude_local");
    await service.submitCode("claude_local", "good-code");
    await vi.waitFor(async () => expect((await service.status("claude_local")).signIn.state).toBe("failed"));
  });

  it("refuses a code when no sign-in waits for one", async () => {
    const { service } = fakePc();
    await expect(service.submitCode("claude_local", "code")).rejects.toBeInstanceOf(HostAiLoginConflictError);
  });

  it("ends the whole process tree with taskkill when cancelled", async () => {
    const { pc, service } = fakePc();
    await service.start("claude_local");
    const login = pc.claudeLogin!;
    const cancelled = await service.cancel("claude_local");
    expect(cancelled.signIn).toEqual({ state: "cancelled", url: null, acceptsCode: false, error: null });
    expect(pc.spawned).toContainEqual({ command: "C:\\Windows\\System32\\taskkill.exe", args: ["/PID", String(login.pid), "/T", "/F"] });
  });

  it("gives up after 10 minutes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { pc, service } = fakePc();
    await service.start("claude_local");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect((await service.status("claude_local")).signIn).toMatchObject({
      state: "failed", error: "The sign-in took longer than 10 minutes. Start it again.",
    });
    expect(pc.spawned.some((entry) => entry.command.endsWith("taskkill.exe"))).toBe(true);
  });
});

describe("Codex sign-in on this PC", () => {
  it("opens the OpenAI page itself and confirms the completed sign-in", async () => {
    const { pc, service, completeCodexLogin } = fakePc();
    const started = await service.start("codex_local");
    expect(started.signIn).toEqual({ state: "running", url: CODEX_URL, acceptsCode: false, error: null });
    expect(pc.opened).toEqual([CODEX_URL]);
    pc.codexSignedIn = true;
    completeCodexLogin({ success: true, error: null });
    await vi.waitFor(async () => expect((await service.status("codex_local")).signIn.state).toBe("succeeded"));
    expect(await service.status("codex_local")).toMatchObject({ signedIn: true, plan: "Plus" });
  });

  it("reports Codex's own reason when the sign-in fails", async () => {
    const { service, completeCodexLogin } = fakePc();
    await service.start("codex_local");
    completeCodexLogin({ success: false, error: "Login was cancelled in the browser" });
    await vi.waitFor(async () => expect((await service.status("codex_local")).signIn).toMatchObject({
      state: "failed", error: "Codex could not sign in: Login was cancelled in the browser. Start the sign-in again.",
    }));
  });

  it("does not open a page outside openai.com and chatgpt.com", async () => {
    const { pc, service } = fakePc({ codexAuthUrl: "https://example.test/login" });
    await service.start("codex_local");
    await vi.waitFor(async () => expect((await service.status("codex_local")).signIn.state).toBe("failed"));
    expect(pc.opened).toEqual([]);
  });

  it("asks Codex to drop the sign-in and ends its process tree on shutdown", async () => {
    const { pc, service } = fakePc();
    await service.start("codex_local");
    const login = pc.codexLogin!;
    await service.stop();
    expect(login.input.join("")).toContain("\"method\":\"account/login/cancel\"");
    expect(pc.spawned).toContainEqual({ command: "C:\\Windows\\System32\\taskkill.exe", args: ["/PID", String(login.pid), "/T", "/F"] });
  });
});

describe("PC sign-in helpers", () => {
  it("trusts only https pages on OpenAI's own sites", () => {
    expect(isTrustedCodexSignInUrl("https://auth.openai.com/oauth/authorize")).toBe(true);
    expect(isTrustedCodexSignInUrl("https://chatgpt.com/auth")).toBe(true);
    expect(isTrustedCodexSignInUrl("http://auth.openai.com/oauth/authorize")).toBe(false);
    expect(isTrustedCodexSignInUrl("https://openai.com.example.test/")).toBe(false);
    expect(isTrustedCodexSignInUrl("not a url")).toBe(false);
  });

  it("names plans as people know them", () => {
    expect(hostAiPlanName("max")).toBe("Max");
    expect(hostAiPlanName("plus")).toBe("Plus");
    expect(hostAiPlanName("max_20x")).toBe("Max 20x");
    expect(hostAiPlanName(null)).toBeNull();
  });
});
