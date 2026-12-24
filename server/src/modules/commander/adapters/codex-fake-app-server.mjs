// A stand-in for `codex app-server` in the tests of codex-engine.ts. FAKE_CODEX_ACCOUNT picks
// the account, FAKE_CODEX_MODELS the models it offers; the words of a question pick what the turn
// does. Every line it receives is appended to FAKE_CODEX_LOG.
import { appendFileSync } from "node:fs";

const account = process.env.FAKE_CODEX_ACCOUNT ?? "chatgpt";
const models = (process.env.FAKE_CODEX_MODELS ?? "gpt-6.3-astra,gpt-6-luna").split(",");
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const notify = (method, params) => send({ method, params: { threadId: "thread-1", ...params } });
let turnNumber = 0;
let running = null;
let unanswered = 0;

function message(id, words, phase = null) {
  notify("item/started", { item: { type: "agentMessage", id, text: "", phase } });
  for (const delta of words) notify("item/agentMessage/delta", { itemId: id, delta });
  notify("item/completed", { item: { type: "agentMessage", id, text: words.join("") } });
}

function finish(status, error = null) {
  if (!running) return;
  notify("thread/tokenUsage/updated", { turnId: running, tokenUsage: { last: { totalTokens: 1234 }, total: { totalTokens: 9999 } } });
  notify("turn/completed", { turn: { id: running, status, error } });
  running = null;
}

function play(text) {
  if (text.includes("hello")) {
    message("m1", ["Hel", "lo", "."], "final_answer");
    finish("completed");
  } else if (text.includes("source")) {
    message("m1", ["Acme has 12 people", "\ue200cite\ue202tur", "n0search1\ue201", "."]);
    finish("completed");
  } else if (text.includes("remarks")) {
    message("m1", ["First I look at Acme. ", "Then at Globex."], "commentary");
    if (!text.includes("only")) {
      notify("item/started", { item: { type: "mcpToolCall", id: "mcp1", server: "wispos", tool: "overview" } });
      notify("item/completed", { item: { type: "mcpToolCall", id: "mcp1", server: "wispos", tool: "overview" } });
      message("m2", ["All is quiet."]);
    }
    finish("completed");
  } else if (text.includes("search")) {
    message("m1", ["Let me look."]);
    notify("item/started", { item: { type: "webSearch", id: "ws1", query: "" } });
    notify("item/started", { item: { type: "mcpToolCall", id: "mcp1", server: "wispos", tool: "list_companies" } });
    notify("item/completed", { item: { type: "mcpToolCall", id: "mcp1", server: "wispos", tool: "list_companies" } });
    notify("item/completed", { item: { type: "webSearch", id: "ws1", query: "weather" } });
    notify("item/started", { item: { type: "reasoning", id: "r1" } });
    notify("item/reasoning/textDelta", { itemId: "r1", delta: "secret thoughts" });
    message("m2", ["Found it."]);
    finish("completed");
  } else if (text.includes("approval")) {
    // The client's initialize had id 1.
    message("m1", ["Before. "]);
    send({ id: 1, method: "mcpServer/elicitation/request", params: { threadId: "thread-1" } });
    send({ id: "x-7", method: "item/tool/requestUserInput", params: { threadId: "thread-1" } });
    send({ id: 8, method: "applyPatchApproval", params: {} });
    unanswered += 3;
  } else if (text.includes("long")) {
    message("m1", ["Once upon a time", ". There was"]);
    notify("item/started", { item: { type: "webSearch", id: "ws9", query: "" } });
  } else if (text.includes("die")) {
    message("m1", ["Half an ans"]);
    setTimeout(() => process.exit(3), 20);
  } else if (text.includes("quota")) {
    finish("failed", { message: "You've hit your usage limit.", codexErrorInfo: "usageLimitExceeded", additionalDetails: null });
  } else if (text.includes("limit")) {
    send({ method: "account/rateLimits/updated", params: { rateLimits: { primary: { usedPercent: 40, resetsAt: 1798000000 }, secondary: { usedPercent: 100, resetsAt: 1798378614 } } } });
    const error = { message: "You've hit your usage limit.", codexErrorInfo: "usageLimitExceeded", additionalDetails: null };
    notify("error", { turnId: running, error, willRetry: false });
    finish("failed", error);
  } else if (text.includes("unauthorized")) {
    finish("failed", { message: "Your access token could not be refreshed.", codexErrorInfo: "unauthorized", additionalDetails: null });
  } else {
    finish("failed", { message: "The model is overloaded. Try again later.", codexErrorInfo: "serverOverloaded", additionalDetails: null });
  }
}

function handle(request) {
  const { id, method, params } = request;
  if (method === undefined) {
    // An answer to one of ours.
    if (--unanswered === 0) {
      message("m2", ["After."]);
      finish("completed");
    }
    return;
  }
  const answer = (result) => send({ id, result });
  if (method === "initialize") answer({ userAgent: "fake", codexHome: "C:/fake" });
  else if (method === "account/read") {
    answer({
      account: account === "none" ? null : account === "apiKey" ? { type: "apiKey" } : { type: "chatgpt", email: "ada@acme.test", planType: "plus" },
      requiresOpenaiAuth: true,
    });
  } else if (method === "config/read") answer({ config: { mcp_servers: { node_repl: { command: "node" }, acme_db: { command: "acme" } } }, origins: {} });
  else if (method === "model/list") {
    answer({
      data: models.map((model) => ({
        id: model, model, isDefault: model === models[0], defaultReasoningEffort: "medium",
        supportedReasoningEfforts: ["low", "medium", "high"].map((reasoningEffort) => ({ reasoningEffort, description: "" })),
      })),
      nextCursor: null,
    });
  } else if (method === "account/rateLimits/read") {
    answer({ rateLimits: { primary: { usedPercent: 100, resetsAt: 1798124595 }, secondary: { usedPercent: 3, resetsAt: 1798378614 } } });
  } else if (method === "thread/start") answer({ thread: { id: "thread-1" }, model: params.model, instructionSources: [] });
  else if (method === "turn/start") {
    running = `turn-${++turnNumber}`;
    // A request of ours with the id of the client's turn/start, which still waits for its answer.
    if (params.input[0].text.includes("approval")) {
      send({ id, method: "item/commandExecution/requestApproval", params: { threadId: "thread-1", command: "dir" } });
      unanswered += 1;
    }
    answer({ turn: { id: running, status: "inProgress", items: [], error: null } });
    notify("turn/started", { turn: { id: running, status: "inProgress" } });
    play(params.input[0].text);
  } else if (method === "turn/interrupt") {
    answer({});
    if (params.turnId === running) finish("interrupted");
  } else if (id !== undefined) send({ id, error: { code: -32601, message: `unknown ${method}` } });
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (process.env.FAKE_CODEX_LOG) appendFileSync(process.env.FAKE_CODEX_LOG, `${line}\n`);
    handle(JSON.parse(line));
  }
});
process.stdin.on("end", () => process.exit(0));
