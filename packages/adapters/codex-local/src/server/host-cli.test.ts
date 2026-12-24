import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readCodexHostAccount, resolveHostCodexCommand } from "./host-cli.js";
import { CodexRpcClient } from "./quota.js";

const roots: string[] = [];
function tree(files: Record<string, string>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-host-cli-"));
  roots.push(root);
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
  return root;
}

const bridge = {
  "package.json": "{}",
  "node_modules/@agentclientprotocol/codex-acp/package.json": JSON.stringify({ name: "@agentclientprotocol/codex-acp" }),
  "node_modules/@openai/codex/package.json": JSON.stringify({ name: "@openai/codex" }),
  "node_modules/@openai/codex/bin/codex.js": "",
};

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("host Codex CLI", () => {
  it("honours CODEX_PATH like the bridge, including a Windows .cmd shim", () => {
    expect(resolveHostCodexCommand(["app-server"], { env: { CODEX_PATH: "/opt/codex/codex" } }))
      .toEqual({ command: "/opt/codex/codex", args: ["app-server"] });
    expect(resolveHostCodexCommand(["app-server"], { platform: "win32", env: { CODEX_PATH: "C:\\npm\\codex.cmd", SystemRoot: "C:\\Windows" } }))
      .toEqual({ command: "C:\\Windows\\System32\\cmd.exe", args: ["/d", "/s", "/c", "\"C:\\npm\\codex.cmd app-server\""], windowsVerbatimArguments: true });
  });

  it("starts the native binary the bridge's bundled launcher would start", () => {
    const root = tree({
      ...bridge,
      "node_modules/@openai/codex-win32-x64/package.json": JSON.stringify({ name: "@openai/codex-win32-x64" }),
      "node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe": "",
    });
    expect(resolveHostCodexCommand(["app-server"], { env: {}, platform: "win32", arch: "x64", from: path.join(root, "package.json") }))
      .toEqual({
        command: path.join(fs.realpathSync(path.join(root, "node_modules/@openai/codex-win32-x64")), "vendor", "x86_64-pc-windows-msvc", "bin", "codex.exe"),
        args: ["app-server"],
      });
  });

  it("runs the bundled launcher through Node when no platform binary is installed", () => {
    const root = tree(bridge);
    expect(resolveHostCodexCommand(["app-server"], { env: {}, platform: "win32", arch: "ia32", execPath: "C:\\node\\node.exe", from: path.join(root, "package.json") }))
      .toEqual({
        command: "C:\\node\\node.exe",
        args: [path.join(fs.realpathSync(path.join(root, "node_modules/@openai/codex")), "bin", "codex.js"), "app-server"],
      });
  });

  it("reads the account/read result", () => {
    expect(readCodexHostAccount({ account: { type: "chatgpt", email: "person@example.test", planType: "plus" }, requiresOpenaiAuth: true }))
      .toEqual({ signedIn: true, method: "subscription", email: "person@example.test", planType: "plus" });
    expect(readCodexHostAccount({ account: { type: "apiKey" } }))
      .toEqual({ signedIn: true, method: "api_key", email: null, planType: null });
    expect(readCodexHostAccount({ account: null, requiresOpenaiAuth: true }))
      .toEqual({ signedIn: false, method: null, email: null, planType: null });
    expect(readCodexHostAccount({})).toBeNull();
  });

  it("hands app-server notifications to the caller", async () => {
    const stdout = Object.assign(new EventEmitter(), { setEncoding: () => {} });
    const stdin = Object.assign(new EventEmitter(), {
      write: vi.fn((line: string) => {
        const request = JSON.parse(line) as { id?: number };
        if (request.id != null) queueMicrotask(() => stdout.emit("data", `${JSON.stringify({ id: request.id, result: { loginId: "l-1" } })}\n`));
      }),
      end: vi.fn(),
    });
    const child = Object.assign(new EventEmitter(), {
      pid: 1, stdout, stdin, stderr: Object.assign(new EventEmitter(), { setEncoding: () => {} }), kill: vi.fn(),
    }) as unknown as ChildProcessWithoutNullStreams;
    const onNotification = vi.fn();
    const client = new CodexRpcClient(child, onNotification);
    await expect(client.request("account/login/start", { type: "chatgpt" })).resolves.toMatchObject({ result: { loginId: "l-1" } });
    stdout.emit("data", `${JSON.stringify({ method: "account/login/completed", params: { loginId: "l-1", success: true } })}\n`);
    expect(onNotification).toHaveBeenCalledWith("account/login/completed", { loginId: "l-1", success: true });
  });
});
