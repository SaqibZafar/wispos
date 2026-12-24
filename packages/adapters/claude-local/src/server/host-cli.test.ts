import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ exec: vi.fn() }));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, execFile: Object.assign(vi.fn(), { [Symbol.for("nodejs.util.promisify.custom")]: mocks.exec }) };
});

import {
  hostCliCommand,
  parseClaudeAuthStatus,
  parseClaudeLoginError,
  parseClaudeLoginUrl,
  resolveHostClaudeCommand,
} from "./host-cli.js";
import { readClaudeAuthStatus } from "./quota.js";

const roots: string[] = [];
function tree(files: Record<string, string>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "claude-host-cli-"));
  roots.push(root);
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe("host Claude CLI", () => {
  it("runs scripts through Node and Windows .cmd shims through cmd.exe", () => {
    expect(hostCliCommand("/opt/claude/cli.js", ["auth", "status"], { execPath: "/usr/bin/node" }))
      .toEqual({ command: "/usr/bin/node", args: ["/opt/claude/cli.js", "auth", "status"] });
    expect(hostCliCommand("C:\\Program Files\\npm\\claude.cmd", ["auth", "status"], { platform: "win32", env: { SystemRoot: "C:\\Windows" } }))
      .toEqual({
        command: "C:\\Windows\\System32\\cmd.exe",
        args: ["/d", "/s", "/c", "\"\"C:\\Program Files\\npm\\claude.cmd\" auth status\""],
        windowsVerbatimArguments: true,
      });
    expect(hostCliCommand("/usr/local/bin/claude.cmd", ["auth"], { platform: "linux" }))
      .toEqual({ command: "/usr/local/bin/claude.cmd", args: ["auth"] });
  });

  it("honours CLAUDE_CODE_EXECUTABLE like the bridge", () => {
    expect(resolveHostClaudeCommand(["auth", "status"], { env: { CLAUDE_CODE_EXECUTABLE: "/opt/claude/claude" } }))
      .toEqual({ command: "/opt/claude/claude", args: ["auth", "status"] });
  });

  it("finds the native binary the bridge's SDK ships", () => {
    const root = tree({
      "package.json": "{}",
      "node_modules/@agentclientprotocol/claude-agent-acp/package.json": JSON.stringify({ name: "@agentclientprotocol/claude-agent-acp" }),
      "node_modules/@anthropic-ai/claude-agent-sdk/package.json": JSON.stringify({ name: "@anthropic-ai/claude-agent-sdk", main: "sdk.mjs" }),
      "node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs": "",
      "node_modules/@anthropic-ai/claude-agent-sdk-win32-x64/package.json": JSON.stringify({ name: "@anthropic-ai/claude-agent-sdk-win32-x64" }),
      "node_modules/@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe": "",
    });
    const resolved = resolveHostClaudeCommand(["auth", "status"], {
      env: { PATH: "" }, platform: "win32", arch: "x64", from: path.join(root, "package.json"),
    });
    expect(resolved).toEqual({
      command: fs.realpathSync(path.join(root, "node_modules/@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe")),
      args: ["auth", "status"],
    });
  });

  it.runIf(process.platform === "win32")("falls back to the claude.cmd shim on PATH", () => {
    const root = tree({ "package.json": "{}", "bin/claude.cmd": "@echo off" });
    // No SDK ships a binary for this architecture, so resolution reaches PATH.
    const resolved = resolveHostClaudeCommand(["auth", "status"], {
      env: { PATH: path.join(root, "bin"), PATHEXT: ".EXE;.CMD", SystemRoot: "C:\\Windows" },
      arch: "ia32",
      from: path.join(root, "package.json"),
    });
    expect(resolved.command).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(resolved.args.at(-1)?.toLowerCase()).toContain(path.join(root, "bin", "claude.cmd").toLowerCase());
  });

  it("reads auth status JSON without keeping more than it needs", () => {
    expect(parseClaudeAuthStatus(JSON.stringify({
      loggedIn: true, authMethod: "claude.ai", email: "person@example.test", orgName: "Org", subscriptionType: "max",
    }))).toEqual({ loggedIn: true, method: "subscription", account: "person@example.test", plan: "max" });
    expect(parseClaudeAuthStatus(JSON.stringify({ loggedIn: true, authMethod: "console", orgName: "Org" })))
      .toEqual({ loggedIn: true, method: "api_key", account: "Org", plan: null });
    expect(parseClaudeAuthStatus(JSON.stringify({ loggedIn: false, authMethod: "none" })))
      .toEqual({ loggedIn: false, method: null, account: null, plan: null });
    expect(parseClaudeAuthStatus("Not logged in")).toBeNull();
    expect(parseClaudeAuthStatus("{}")).toBeNull();
  });

  it("reads the sign-in page and a refused code from auth login output", () => {
    const stdout = "Opening browser to sign in…\nIf the browser didn't open, visit:\n\u001B[1mhttps://claude.ai/oauth/authorize?code=true&state=abc\u001B[0m\nPaste code here if prompted > ";
    expect(parseClaudeLoginUrl(stdout)).toBe("https://claude.ai/oauth/authorize?code=true&state=abc");
    expect(parseClaudeLoginUrl("Opening browser to sign in…")).toBeNull();
    // A URL split across two output chunks is not read until its line ends.
    expect(parseClaudeLoginUrl("visit:\nhttps://claude.ai/oauth/auth")).toBeNull();
    expect(parseClaudeLoginError("debug line\nCouldn't log in: Invalid code\n")).toBe("Couldn't log in: Invalid code");
    expect(parseClaudeLoginError("something else")).toBeNull();
  });

  it("asks the Claude Code the bridge runs for usage auth status", async () => {
    vi.stubEnv("CLAUDE_CODE_EXECUTABLE", "/opt/claude/claude");
    mocks.exec.mockResolvedValue({ stdout: JSON.stringify({ loggedIn: true, authMethod: "claude.ai", subscriptionType: "max" }) });
    await expect(readClaudeAuthStatus()).resolves.toEqual({ loggedIn: true, authMethod: "claude.ai", subscriptionType: "max" });
    expect(mocks.exec).toHaveBeenCalledWith("/opt/claude/claude", ["auth", "status"], expect.objectContaining({ windowsHide: true }));
  });
});
