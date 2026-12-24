import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import express, { type RequestHandler } from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommanderEvent, DeploymentMode } from "@paperclipai/shared";
import { errorHandler } from "../middleware/error-handler.js";
import { apiCompression } from "../middleware/api-compression.js";
import { Commander } from "../modules/commander/application/commander.js";
import type { Engine, EngineListener, EngineOutcome } from "../modules/commander/application/ports.js";
import { createConversationLog } from "../modules/commander/adapters/conversation-log.js";
import { createFileStore } from "../modules/commander/adapters/file-store.js";
import { createSettingsStore } from "../modules/commander/adapters/settings-store.js";
import { runActingThrough } from "../services/acting-through.js";

const mockLogActivity = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../services/index.js", () => ({
  instanceSettingsService: () => ({ listCompanyIds: async () => ["company-1", "company-2"] }),
  logActivity: mockLogActivity,
}));

const { commanderRoutes } = await import("../routes/commander.js");

/** Answers each question in two pieces; the second waits for `release` when a test holds it. */
function fakeEngine() {
  let hold: Promise<void> | null = null;
  let release = () => undefined as void;
  const engine: Engine = {
    id: "claude", name: "Claude", models: { quick: "Haiku 5.5", balanced: "Sonnet 5.5", thorough: "Opus 5.5" },
    installed: () => true,
    open: async () => ({
      closed: false,
      async send(_message: string, listener: EngineListener): Promise<EngineOutcome> {
        listener.text("Good afternoon, ");
        if (hold) await hold;
        listener.text("sir.");
        return { kind: "done", failure: null, contextTokens: 100 };
      },
      interrupt: async () => undefined,
      close: async () => undefined,
    }),
  };
  return { engine, holdNextAnswer: () => { hold = new Promise((resolve) => { release = resolve; }); return () => release(); } };
}

let root: string;
let commander: Commander;
let fake: ReturnType<typeof fakeEngine>;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "commander-routes-"));
  fake = fakeEngine();
  mockLogActivity.mockClear();
  const api = { request: async () => ({ status: 200, body: {} }) };
  commander = new Commander({
    engines: [fake.engine],
    files: createFileStore({ root, now: () => new Date() }),
    settings: createSettingsStore(path.join(root, "settings.json")),
    log: createConversationLog(path.join(root, "conversation"), () => new Date()),
    api: { wisp: api, ultron: api },
    tools: [],
    situation: { describe: async () => "Acme (ACM): all quiet." },
    folder: path.join(root, "work"),
    toolsUrl: "http://127.0.0.1:9/mcp/commander",
    now: () => new Date(),
    newId: randomUUID,
    newToken: () => "secret",
    logOwnChange: async () => undefined,
    warn: () => undefined,
  });
});
afterEach(async () => {
  await commander.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

const operator: Express.Request["actor"] = { type: "board", userId: "local-board", isInstanceAdmin: true, source: "local_implicit" };

function app(options: { actor?: Express.Request["actor"]; deploymentMode?: DeploymentMode; through?: string; withCommander?: boolean } = {}) {
  const server = express();
  server.use(express.json());
  server.use("/api", apiCompression());
  const actor: RequestHandler = (req, _res, next) => {
    req.actor = options.actor ?? operator;
    if (options.through) runActingThrough(options.through, () => next());
    else next();
  };
  server.use(actor);
  server.use("/api", commanderRoutes({} as never, options.withCommander === false ? null : commander, { deploymentMode: options.deploymentMode ?? "local_trusted" }));
  server.use(errorHandler);
  return server;
}

const ask = (server: express.Express, text = "How are things?") =>
  request(server).post("/api/commander/exchanges").send({ id: randomUUID(), text, persona: "wisp" });

describe("commander routes", () => {
  it("are there only for the person at this computer on a local installation", async () => {
    const cases: Array<Parameters<typeof app>[0]> = [
      { deploymentMode: "authenticated" },
      { withCommander: false },
      { actor: { type: "agent", agentId: "agent-1", companyId: "company-1", source: "agent_key" } },
      { actor: { type: "board", userId: "local-board", isInstanceAdmin: true, source: "board_key" } },
      { through: "Ultron" },
    ];
    for (const options of cases) {
      const server = app(options);
      const state = await request(server).get("/api/commander");
      expect(state.status).toBe(200);
      expect(state.body).toMatchObject({ unavailable: "not_local", engines: [], open: [], confirmations: [] });
      expect((await ask(server)).status).toBe(403);
      expect((await request(server).get("/api/commander/files")).status).toBe(403);
      expect((await request(server).post("/api/commander/confirmations/decide").send({ id: randomUUID(), confirmationIds: [randomUUID()], agreed: true, persona: "wisp" })).status).toBe(403);
    }
  });

  it("shows the state and prepares the engine", async () => {
    const server = app();
    const state = await request(server).get("/api/commander");
    expect(state.body).toEqual({
      unavailable: null, settings: { engine: "claude", level: "balanced" }, open: [], confirmations: [],
      engines: [{ engine: "claude", name: "Claude", installed: true, models: { quick: "Haiku 5.5", balanced: "Sonnet 5.5", thorough: "Opus 5.5" } }],
    });
    expect((await request(server).post("/api/commander/prepare").send({ persona: "ultron" })).status).toBe(204);
    expect((await request(server).post("/api/commander/prepare").send({ persona: "jarvis" })).status).toBe(400);
  });

  it("streams an answer as NDJSON, each line at once, also when the client accepts compression", async () => {
    const server = app();
    const release = fake.holdNextAnswer();
    const asked = await ask(server);
    expect(asked.status).toBe(200);
    expect(asked.body).toMatchObject({ question: "How are things?", status: "working" });
    const listening = server.listen(0, "127.0.0.1");
    await new Promise((resolve) => listening.once("listening", resolve));
    const { port } = listening.address() as AddressInfo;
    try {
      const response = await new Promise<{ headers: http.IncomingHttpHeaders; lines: CommanderEvent[] }>((resolve, reject) => {
        http.get({ host: "127.0.0.1", port, path: `/api/commander/exchanges/${asked.body.id}/events`, headers: { "Accept-Encoding": "gzip" } }, (res) => {
          let text = "";
          res.setEncoding("utf8");
          // The answer only goes on once the first line has arrived, so a buffered stream would never end.
          res.on("data", (chunk: string) => { text += chunk; if (text.includes("\n")) release(); });
          res.on("end", () => resolve({ headers: res.headers, lines: text.trim().split("\n").map((line) => JSON.parse(line)) }));
          res.on("error", reject);
        }).on("error", reject);
      });
      expect(response.headers["content-type"]).toBe("application/x-ndjson; charset=utf-8");
      expect(response.headers["cache-control"]).toBe("no-store, no-transform");
      expect(response.headers["x-accel-buffering"]).toBe("no");
      expect(response.headers["content-encoding"]).toBeUndefined();
      const [first, ...rest] = response.lines;
      const last = rest.pop();
      expect(first.type).toBe("exchange");
      expect(rest.every((line) => line.type === "text")).toBe(true);
      const streamed = (first.type === "exchange" ? first.exchange.answer : "") + rest.map((line) => (line.type === "text" ? line.text : "")).join("");
      expect(streamed).toBe("Good afternoon, sir.");
      expect(last).toMatchObject({ type: "exchange", exchange: { status: "done", answer: "Good afternoon, sir." } });
    } finally {
      await new Promise((resolve) => listening.close(resolve));
    }
  });

  it("gives an exchange that is over as one line, and does not know unknown ones", async () => {
    const server = app();
    const asked = await ask(server);
    await vi.waitFor(async () => expect((await request(server).get("/api/commander")).body.open).toEqual([]));
    const events = await request(server).get(`/api/commander/exchanges/${asked.body.id}/events`);
    expect(events.text.trim().split("\n").map((line) => JSON.parse(line).type)).toEqual(["exchange"]);
    expect((await request(server).post(`/api/commander/exchanges/${asked.body.id}/stop`)).body).toMatchObject({ status: "done" });
    expect((await request(server).get(`/api/commander/exchanges/${randomUUID()}/events`)).status).toBe(404);
    expect((await request(server).get("/api/commander/exchanges/not-an-id/events")).status).toBe(404);
    expect((await request(server).post(`/api/commander/exchanges/${randomUUID()}/stop`)).status).toBe(404);
    expect((await request(server).post("/api/commander/confirmations/decide").send({ id: randomUUID(), confirmationIds: [randomUUID()], agreed: true, persona: "wisp" })).status).toBe(409);
    const conversation = await request(server).get("/api/commander/conversation?limit=5");
    expect(conversation.body).toMatchObject({ exchanges: [{ id: asked.body.id, answer: "Good afternoon, sir." }], more: false });
  });

  it("saves files with their size in every organization's activity, never their text", async () => {
    const server = app();
    const files = await request(server).get("/api/commander/files");
    expect(files.body.files.map((file: { path: string }) => file.path)).toEqual(["wisp/SOUL.md", "ultron/SOUL.md", "AGENTS.md", "MEMORY.md"]);
    const memory = files.body.files.find((file: { id: string }) => file.id === "memory");
    const saved = await request(server).put("/api/commander/files/memory").send({ content: "# Memory\n- Tea at four.\n", baseHash: memory.hash });
    expect(saved.status).toBe(200);
    expect(mockLogActivity).toHaveBeenCalledTimes(2);
    expect(mockLogActivity).toHaveBeenCalledWith({}, expect.objectContaining({
      companyId: "company-2", actorType: "user", actorId: "local-board", action: "commander.file_updated", entityType: "commander",
      details: { file: "MEMORY.md", bytes: 24 },
    }));

    const stale = await request(server).put("/api/commander/files/memory").send({ content: "# Memory\n- Coffee.\n", baseHash: memory.hash });
    expect(stale.status).toBe(409);
    expect(stale.body.file).toMatchObject({ id: "memory", content: "# Memory\n- Tea at four.\n", hash: saved.body.hash });

    const blank = await request(server).put("/api/commander/files/memory").send({ content: "  ", baseHash: saved.body.hash });
    expect([blank.status, blank.body.error]).toEqual([422, "A file cannot be empty. Write something, or restore an earlier version."]);
    expect((await request(server).put("/api/commander/files/diary").send({ content: "x", baseHash: "y" })).status).toBe(404);

    const versions = await request(server).get("/api/commander/files/memory/versions");
    expect(versions.body.map((version: { source: string }) => version.source)).toEqual(["editor", "original"]);
    expect((await request(server).get("/api/commander/files/memory/versions/original")).body).toEqual({ content: memory.content });
    expect((await request(server).get("/api/commander/files/memory/versions/000000000000001-editor-ab")).status).toBe(404);
    const restored = await request(server).post("/api/commander/files/memory/restore").send({ version: "original", baseHash: saved.body.hash });
    expect(restored.body).toMatchObject({ isOriginal: true });
    expect(mockLogActivity).toHaveBeenLastCalledWith({}, expect.objectContaining({ action: "commander.file_restored", details: expect.objectContaining({ version: "original", file: "MEMORY.md" }) }));
  });

  it("changes the settings and starts afresh, and says so in the activity", async () => {
    const server = app();
    const changed = await request(server).patch("/api/commander/settings").send({ level: "thorough" });
    expect(changed.body).toEqual({ engine: "claude", level: "thorough" });
    expect(mockLogActivity).toHaveBeenCalledWith({}, expect.objectContaining({ action: "commander.settings_updated", details: { engine: "claude", level: "thorough", changedKeys: ["level"] } }));
    expect((await request(server).patch("/api/commander/settings").send({})).status).toBe(400);
    expect((await request(server).post("/api/commander/conversation/fresh")).status).toBe(204);
    expect(mockLogActivity).toHaveBeenLastCalledWith({}, expect.objectContaining({ action: "commander.conversation_restarted" }));
  });
});
