import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EngineFailure, type EngineListener, type EngineSession } from "../application/ports.js";
import { chooseModel, codexEnvironment, codexThreadConfig, createCodexEngine, withoutCitations } from "./codex-engine.js";
import { answerServerRequest } from "./codex-rpc.js";

const FAKE = fileURLToPath(new URL("./codex-fake-app-server.mjs", import.meta.url));

function recorder() {
  const events: string[] = [];
  const listener: EngineListener = {
    text: (delta) => events.push(`text:${delta}`),
    paragraph: () => events.push("paragraph"),
    toolStarted: (id, name) => events.push(`start:${id}:${name}`),
    toolFinished: (id, ok) => events.push(`end:${id}:${ok}`),
  };
  return { events, listener, answer: () => events.filter((event) => event.startsWith("text:")).map((event) => event.slice(5)).join("") };
}

describe("the Codex engine against a fake app-server", () => {
  let folder: string;
  let log: string;
  let session: EngineSession | null;

  beforeEach(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), "codex-engine-"));
    log = path.join(folder, "received.jsonl");
    session = null;
  });
  afterEach(async () => {
    await session?.close();
    await rm(folder, { recursive: true, force: true });
  });

  const engine = (env: Record<string, string> = {}) =>
    createCodexEngine({ env: { ...process.env, CODEX_PATH: FAKE, FAKE_CODEX_LOG: log, ...env } });
  const open = async (env: Record<string, string> = {}, level: "quick" | "balanced" | "thorough" = "balanced") => {
    session = await engine(env).open({ instructions: "You are Wisp.", level, tools: { url: "http://127.0.0.1:1/mcp/commander", token: "secret-1" }, folder });
    return session;
  };
  const received = async () => (await readFile(log, "utf8")).trim().split("\n").map((line) => JSON.parse(line));

  it("starts a thread that is saved nowhere, with the commander's instructions and only its own tools", async () => {
    await open();
    const start = (await received()).find((message) => message.method === "thread/start");
    expect(start.params).toMatchObject({
      model: "gpt-6.3-astra", cwd: folder, environments: [], sandbox: "read-only", approvalPolicy: "never", ephemeral: true,
      serviceTier: null, baseInstructions: "You are Wisp.",
    });
    expect(start.params.config).toMatchObject({
      "mcp_servers.wispos": { url: "http://127.0.0.1:1/mcp/commander", bearer_token_env_var: "WISPOS_COMMANDER_TOKEN" },
      "mcp_servers.node_repl.enabled": false,
      "mcp_servers.acme_db.enabled": false,
      "features.hooks": false,
      "features.shell_tool": false,
      notify: [],
    });
    expect(JSON.stringify(await received())).not.toContain("secret-1");
  });

  it("streams the answer word by word and reports how large the conversation has grown", async () => {
    const { events, listener } = recorder();
    const outcome = await (await open()).send("Say hello", listener);
    expect(outcome).toEqual({ kind: "done", failure: null, contextTokens: 1234 });
    expect(events).toEqual(["paragraph", "text:Hel", "text:lo", "text:."]);
    const turn = (await received()).find((message) => message.method === "turn/start");
    expect(turn.params).toMatchObject({ threadId: "thread-1", effort: "low", input: [{ type: "text", text: "Say hello" }] });
  });

  it("starts a new paragraph with each message, shows its web search, and keeps reasoning, the commander's tools and what it says before a tool out", async () => {
    const { events, listener } = recorder();
    await (await open()).send("Please search", listener);
    expect(events).toEqual(["paragraph", "start:ws1:web_search", "end:ws1:true", "paragraph", "text:Found it."]);
  });

  it("leaves out what Codex itself marks as a remark, unless it says nothing else", async () => {
    const current = await open();
    const first = recorder(), second = recorder();
    await current.send("with remarks", first.listener);
    await current.send("only remarks", second.listener);
    expect(first.answer()).toBe("All is quiet.");
    expect(second.answer()).toBe("First I look at Acme. Then at Globex.");
  });

  it("leaves out the marks Codex puts around its web sources, also when one is split over pieces", async () => {
    const { answer, listener } = recorder();
    await (await open()).send("with a source", listener);
    expect(answer()).toBe("Acme has 12 people.");
  });

  it("declines what the app-server asks in the middle of a turn, even under an id of its own requests", async () => {
    const { listener, answer } = recorder();
    const outcome = await (await open()).send("needs approval", listener);
    expect(outcome.kind).toBe("done");
    expect(answer()).toBe("Before. After.");
    const answers = (await received()).filter((message) => message.method === undefined);
    expect(answers).toEqual([
      { id: 6, result: { decision: "decline" } },
      { id: 1, result: { action: "decline", content: null, _meta: null } },
      { id: "x-7", error: { code: -32601, message: "WispOS does not allow this here." } },
      { id: 8, result: { decision: { denied: { rejection: "WispOS does not allow this here." } } } },
    ]);
  });

  it("stops an answer at once and goes on with the next question", async () => {
    const current = await open();
    const first = recorder();
    const answering = current.send("tell a long story", first.listener);
    await expect.poll(() => first.answer()).toBe("Once upon a time. There was");
    await current.interrupt();
    expect(await answering).toMatchObject({ kind: "interrupted", failure: null });
    expect(first.events).toContain("end:ws9:false");
    const next = recorder();
    expect((await current.send("hello again", next.listener)).kind).toBe("done");
    expect(next.answer()).toBe("Hello.");
    expect(current.closed).toBe(false);
  });

  it("ends a running answer as interrupted when the process dies", async () => {
    const current = await open();
    const outcome = await current.send("now die", recorder().listener);
    expect(outcome.kind).toBe("failed");
    expect(outcome.failure).toMatchObject({ code: "interrupted", engine: "codex" });
    expect(current.closed).toBe(true);
    expect((await current.send("anyone?", recorder().listener)).failure?.code).toBe("interrupted");
  });

  it("says when the plan's limit is used up and when it resets", async () => {
    const outcome = await (await open()).send("over the limit", recorder().listener);
    expect(outcome).toMatchObject({
      kind: "failed",
      failure: { code: "limit_reached", engine: "codex", retryAt: new Date(1798378614 * 1000).toISOString() },
    });
  });

  it("asks Codex when the limit resets if it had not said so yet", async () => {
    const outcome = await (await open()).send("quota", recorder().listener);
    expect(outcome.failure).toMatchObject({ code: "limit_reached", retryAt: new Date(1798124595 * 1000).toISOString() });
  });

  it("tells a refused sign-in and any other failure in one sentence", async () => {
    const current = await open();
    expect((await current.send("unauthorized", recorder().listener)).failure?.code).toBe("signed_out");
    expect((await current.send("anything", recorder().listener)).failure).toEqual({
      code: "failed", engine: "codex", message: "Codex could not answer: The model is overloaded.", retryAt: null,
    });
  });

  it("refuses to open when Codex is signed out or uses an API key", async () => {
    for (const account of ["none", "apiKey"]) {
      const opening = engine({ FAKE_CODEX_ACCOUNT: account })
        .open({ instructions: "x", level: "quick", tools: { url: "http://127.0.0.1:1/mcp", token: "t" }, folder });
      await expect(opening).rejects.toBeInstanceOf(EngineFailure);
      await expect(opening).rejects.toMatchObject({ failure: { code: "signed_out", engine: "codex" } });
    }
  });

  it("falls back to the account's default model when the one for the level is not offered", async () => {
    await open({ FAKE_CODEX_MODELS: "gpt-7-nova,gpt-6.3-astra" }, "quick");
    const start = (await received()).find((message) => message.method === "thread/start");
    expect(start.params.model).toBe("gpt-7-nova");
  });

  it("says Codex is not installed when its program is missing", async () => {
    const missing = createCodexEngine({ env: { ...process.env, CODEX_PATH: path.join(folder, "codex.exe") } });
    expect(missing.installed()).toBe(false);
    await expect(missing.open({ instructions: "x", level: "quick", tools: { url: "u", token: "t" }, folder }))
      .rejects.toMatchObject({ failure: { code: "not_installed", engine: "codex" } });
  });
});

describe("what Codex is given", () => {
  it("keeps the server's secrets, API keys and markers out of its environment, and adds the tools' secret", () => {
    const env = codexEnvironment({
      PATH: "C:\\bin", CODEX_HOME: "C:\\Users\\ada\\.codex", PAPERCLIP_API_KEY: "k", Paperclip_Home: "h", DATABASE_URL: "postgres://",
      BETTER_AUTH_SECRET: "s", OPENAI_API_KEY: "sk", CODEX_API_KEY: "ck", CLAUDECODE: "1",
    }, "secret-1");
    expect(env).toEqual({ PATH: "C:\\bin", CODEX_HOME: "C:\\Users\\ada\\.codex", WISPOS_COMMANDER_TOKEN: "secret-1" });
  });

  it("turns off the person's own MCP servers but never the commander's", () => {
    const config = codexThreadConfig("http://127.0.0.1:1/mcp", ["wispos", "acme"]);
    expect(config["mcp_servers.acme.enabled"]).toBe(false);
    expect(config["mcp_servers.wispos.enabled"]).toBeUndefined();
  });

  it("picks a supported reasoning effort for a fallback model", () => {
    expect(chooseModel("thorough", [{ id: "gpt-7-nova", isDefault: true, efforts: ["high"], defaultEffort: "high" }]))
      .toEqual({ model: "gpt-7-nova", effort: "high" });
    expect(chooseModel("quick", [{ id: "gpt-6-luna", isDefault: false, efforts: ["low"], defaultEffort: "medium" }]))
      .toEqual({ model: "gpt-6-luna", effort: "low" });
  });

  it("lets a source mark that never ends through instead of swallowing the rest of the answer", () => {
    const start = withoutCitations("", "Four \ue200cite");
    expect(start).toEqual({ text: "Four ", held: "\ue200cite" });
    expect(withoutCitations(start.held, "x".repeat(400)).text).toBe(`cite${"x".repeat(400)}`);
  });

  it("answers an unknown request of the app-server with an error, so that it never waits", () => {
    expect(answerServerRequest("account/chatgptAuthTokens/refresh")).toEqual({ error: { code: -32601, message: "WispOS does not allow this here." } });
  });
});
