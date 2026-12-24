import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { EngineListener, EngineSession } from "../application/ports.js";
import { EngineFailure } from "../application/ports.js";
import { claudeEnvironment, createClaudeEngine } from "./claude-engine.js";

/** Stands in for claude.exe: answers each stream-json line the way the real one does. */
const FAKE_CLI = String.raw`
import fs from "node:fs";
const report = process.env.FAKE_REPORT;
const mcp = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf("--mcp-config") + 1], "utf8"));
fs.writeFileSync(report, JSON.stringify({
  args: process.argv.slice(2), cwd: process.cwd(), token: process.env.WISPOS_COMMANDER_TOKEN, mcp,
  system: fs.readFileSync(process.argv[process.argv.indexOf("--system-prompt-file") + 1], "utf8"),
  env: Object.keys(process.env),
}));
const out = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const stream = (event) => out({ type: "stream_event", event });
let waiting = null;
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = JSON.parse(buffer.slice(0, index));
    buffer = buffer.slice(index + 1);
    if (line.type === "control_request") {
      out({ type: "control_response", response: { subtype: "success", request_id: line.request_id } });
      clearTimeout(waiting);
      out({ type: "result", subtype: "error_during_execution", is_error: true, terminal_reason: "aborted_streaming", usage: {} });
      continue;
    }
    const text = line.message.content[0].text;
    if (text === "hello") {
      stream({ type: "message_start", message: { usage: { input_tokens: 10, cache_read_input_tokens: 2000, cache_creation_input_tokens: 300 } } });
      stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
      stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello" } });
      stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: " there." } });
      stream({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "web-1", name: "WebSearch", input: {} } });
      stream({ type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "own-1", name: "mcp__wispos__overview", input: {} } });
      stream({ type: "content_block_start", index: 3, content_block: { type: "tool_use", id: "slip-1", name: "overview", input: {} } });
      out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "web-1", content: "results" }, { type: "tool_result", tool_use_id: "own-1", content: "{}" }] } });
      stream({ type: "message_start", message: { usage: { input_tokens: 20, cache_read_input_tokens: 2400, cache_creation_input_tokens: 0 } } });
      stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
      stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Found it." } });
      stream({ type: "message_delta", delta: {}, usage: { output_tokens: 30 } });
      out({ type: "result", subtype: "success", is_error: false, result: "Hello there.Found it.", usage: { input_tokens: 30, output_tokens: 99 } });
    } else if (text === "tell me") {
      stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
      for (const delta of ["Acme", " is well. Two", " tasks", " wait."]) stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: delta } });
      stream({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "own-2", name: "mcp__wispos__overview", input: {} } });
      stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
      stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Ada has both." } });
      out({ type: "result", subtype: "success", is_error: false, result: "", usage: {} });
    } else if (text === "slow") {
      stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
      stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Let me think" } });
      waiting = setTimeout(() => undefined, 60000);
    } else if (text === "die") {
      process.exit(3);
    } else if (text === "signed out") {
      out({ type: "result", subtype: "success", is_error: true, result: "Invalid API key · Please run /login", usage: {} });
    } else if (text === "limit") {
      out({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1798200000, rateLimitType: "five_hour" } });
      out({ type: "result", subtype: "success", is_error: true, result: "Claude AI usage limit reached", usage: {} });
    } else if (text === "hang") {
      waiting = setTimeout(() => undefined, 60000);
    }
  }
});
`;

let dir: string;
let fake: string;
const sessions: EngineSession[] = [];

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "commander-claude-"));
  fake = path.join(dir, "fake-claude.mjs");
  await writeFile(fake, FAKE_CLI);
  return () => rm(dir, { recursive: true, force: true });
});
afterEach(async () => {
  for (const session of sessions.splice(0)) await session.close();
});

function recorder() {
  const events: Array<[string, ...unknown[]]> = [];
  const listener: EngineListener = {
    text: (delta) => events.push(["text", delta]),
    paragraph: () => events.push(["paragraph"]),
    toolStarted: (id, name) => events.push(["toolStarted", id, name]),
    toolFinished: (id, ok) => events.push(["toolFinished", id, ok]),
  };
  return { events, listener };
}

async function open(extraEnv: Record<string, string> = {}) {
  const report = path.join(dir, `report-${sessions.length}-${Date.now()}.json`);
  const work = await mkdtemp(path.join(dir, "work-"));
  const engine = createClaudeEngine({
    env: { ...process.env, CLAUDE_CODE_EXECUTABLE: fake, FAKE_REPORT: report, PAPERCLIP_AGENT_ID: "agent", DATABASE_URL: "postgres://secret", CLAUDECODE: "1", ANTHROPIC_API_KEY: "sk-ant", ...extraEnv },
  });
  const session = await engine.open({ instructions: "# wisp/SOUL.md\n\nYou are Wisp.\n", level: "quick", tools: { url: "http://127.0.0.1:4300/mcp/commander", token: "the-secret" }, folder: work });
  sessions.push(session);
  const readReport = async () => JSON.parse(await readFile(report, "utf8")) as { args: string[]; cwd: string; token: string; mcp: unknown; system: string; env: string[] };
  return { engine, session, work, readReport };
}

describe("the Claude engine", () => {
  it("starts Claude Code on this computer's sign-in, with nothing of the person's set-up and no secret in a file or the command line", async () => {
    const { engine, session, work, readReport } = await open();
    expect(engine.installed()).toBe(true);
    expect(engine.models).toEqual({ quick: "Haiku 5.5", balanced: "Sonnet 5.5", thorough: "Opus 5.5" });
    await session.send("hello", recorder().listener);
    const report = await readReport();
    expect(report.args).toEqual(expect.arrayContaining(["--input-format", "stream-json", "--restricted", "--no-session-persistence", "--strict-mcp-config", "--model", "claude-haiku-5-5", "--effort", "low"]));
    expect(report.args[report.args.indexOf("--setting-sources") + 1]).toBe("");
    expect(report.args[report.args.indexOf("--tools") + 1]).toBe("WebSearch");
    expect(report.args.join(" ")).not.toContain("the-secret");
    expect(report.system).toBe("# wisp/SOUL.md\n\nYou are Wisp.\n");
    expect(report.mcp).toEqual({ mcpServers: { wispos: { type: "http", url: "http://127.0.0.1:4300/mcp/commander", headers: { Authorization: "Bearer ${WISPOS_COMMANDER_TOKEN}" } } } });
    expect(report.token).toBe("the-secret");
    expect(path.resolve(report.cwd)).toBe(path.resolve(work));
    for (const key of ["DATABASE_URL", "CLAUDECODE", "ANTHROPIC_API_KEY", "PAPERCLIP_AGENT_ID"]) expect(report.env).not.toContain(key);
    expect(report.env).toContain("DISABLE_AUTOUPDATER");
  });

  it("streams the answer, a paragraph per text block, as soon as it is more than one sentence", async () => {
    const { session } = await open();
    const { events, listener } = recorder();
    expect((await session.send("tell me", listener)).kind).toBe("done");
    expect(events).toEqual([
      ["paragraph"], ["text", "Acme is well. Two"], ["text", " tasks"], ["text", " wait."],
      ["paragraph"], ["text", "Ada has both."],
    ]);
  });

  it("leaves out the sentence it says before it uses a tool, and reports its own tools but not the commander's", async () => {
    const { session } = await open();
    const { events, listener } = recorder();
    const outcome = await session.send("hello", listener);
    expect(events).toEqual([
      ["paragraph"],
      ["toolStarted", "web-1", "WebSearch"], ["toolFinished", "web-1", true],
      ["paragraph"], ["text", "Found it."],
    ]);
    expect(outcome).toEqual({ kind: "done", failure: null, contextTokens: 20 + 2400 + 30 });
    expect(session.closed).toBe(false);
  });

  it("interrupts an answer, and the session goes on", async () => {
    const { session } = await open();
    const answering = session.send("slow", recorder().listener);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await session.interrupt();
    expect((await answering).kind).toBe("interrupted");
    expect((await session.send("hello", recorder().listener)).kind).toBe("done");
  });

  it("ends a running answer as interrupted when the process dies, and says it is closed", async () => {
    const { session } = await open();
    const outcome = await session.send("die", recorder().listener);
    expect(outcome).toMatchObject({ kind: "failed", failure: { code: "interrupted", engine: "claude", message: "Claude stopped before the answer was complete." } });
    expect(session.closed).toBe(true);
    expect((await session.send("hello", recorder().listener)).failure?.code).toBe("interrupted");
  });

  it("tells a signed-out Claude and a used-up plan apart from other failures", async () => {
    const { session } = await open();
    expect((await session.send("signed out", recorder().listener)).failure).toEqual({
      code: "signed_out", engine: "claude", retryAt: null,
      message: "Claude is signed out on this computer. Open a terminal, run claude and sign in with /login.",
    });
    expect((await session.send("limit", recorder().listener)).failure).toEqual({
      code: "limit_reached", engine: "claude", message: "The Claude plan's limit is used up for now.", retryAt: new Date(1798200000 * 1000).toISOString(),
    });
  });

  it("ends the process and everything it started when it is closed", async () => {
    const { session } = await open();
    const answering = session.send("hang", recorder().listener);
    await session.close();
    expect(session.closed).toBe(true);
    expect((await answering).kind).toBe("failed");
  });

  it("goes on when Windows does not let its temporary folder be removed", async () => {
    const { session, readReport } = await open();
    await session.send("hello", recorder().listener);
    const { args } = await readReport();
    const scratch = path.dirname(args[args.indexOf("--system-prompt-file") + 1]!);
    // Windows keeps a folder as long as a process works in it.
    const holder = spawn(process.execPath, ["-e", "setInterval(() => undefined, 1000)"], { cwd: scratch, windowsHide: true, stdio: "ignore" });
    const gone = new Promise((resolve) => holder.once("close", resolve));
    await new Promise((resolve) => holder.once("spawn", resolve));
    const lost: unknown[] = [];
    const note = (error: unknown) => lost.push(error);
    process.on("unhandledRejection", note);
    await session.close();
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    process.off("unhandledRejection", note);
    holder.kill();
    await gone;
    await rm(scratch, { recursive: true, force: true, maxRetries: 10 });
    expect(lost).toEqual([]);
  });

  it("says so when Claude Code is not on this computer", async () => {
    const engine = createClaudeEngine({ env: { ...process.env, CLAUDE_CODE_EXECUTABLE: path.join(dir, "missing.exe") } });
    await expect(engine.open({ instructions: "x", level: "quick", tools: { url: "http://127.0.0.1:1/mcp/commander", token: "t" }, folder: dir }))
      .rejects.toMatchObject({ failure: { code: "not_installed", message: "Claude Code is not on this computer." } });
    await expect(engine.open({ instructions: "x", level: "quick", tools: { url: "u", token: "t" }, folder: dir })).rejects.toBeInstanceOf(EngineFailure);
  });

  it("keeps the server's own secrets and markers out of the environment", () => {
    const env = claudeEnvironment({ Path: "C:\\Windows", PAPERCLIP_HOME: "x", paperclip_api_key: "y", BETTER_AUTH_SECRET: "z", CLAUDECODE_X: "1", CLAUDE_CODE_EXECUTABLE: "c" }, "secret");
    expect(env).toEqual({ Path: "C:\\Windows", CLAUDE_CODE_EXECUTABLE: "c", DISABLE_AUTOUPDATER: "1", WISPOS_COMMANDER_TOKEN: "secret" });
  });
});
