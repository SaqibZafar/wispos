import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { CommanderEvent, CommanderFailure, CommanderFile, CommanderPersona } from "@paperclipai/shared";
import { createConversationLog } from "../adapters/conversation-log.js";
import { createFileStore } from "../adapters/file-store.js";
import { createSettingsStore } from "../adapters/settings-store.js";
import { Commander, CommanderBusy, CommanderConflict, CommanderNotFound } from "./commander.js";
import {
  EngineFailure,
  ToolProblem,
  type ApiAnswer,
  type CommanderTool,
  type Engine,
  type EngineListener,
  type EngineOptions,
  type EngineOutcome,
  type EngineSession,
} from "./ports.js";

interface FakeTurn {
  message: string;
  listener: EngineListener;
  session: FakeSession;
  settle(outcome: Partial<EngineOutcome> & Pick<EngineOutcome, "kind">): void;
}

const GONE: CommanderFailure = { code: "interrupted", engine: "claude", message: "Claude stopped.", retryAt: null };

class FakeSession implements EngineSession {
  closed = false;
  current: FakeTurn | null = null;
  constructor(private readonly engine: FakeEngine, readonly options: EngineOptions) {}
  send(message: string, listener: EngineListener): Promise<EngineOutcome> {
    return new Promise((resolve) => {
      const turn: FakeTurn = {
        message, listener, session: this,
        settle: (outcome) => {
          if (this.current !== turn) return;
          this.current = null;
          resolve({ failure: null, contextTokens: 1_000, ...outcome });
        },
      };
      this.current = turn;
      this.engine.received(turn);
    });
  }
  async interrupt() {
    if (!this.engine.ignoresInterrupt) this.current?.settle({ kind: "interrupted" });
  }
  async close() {
    this.die();
  }
  /** The process ends by itself. */
  die() {
    this.closed = true;
    this.current?.settle({ kind: "failed", failure: GONE });
  }
}

class FakeEngine implements Engine {
  readonly id = "claude" as const;
  readonly name = "Claude";
  readonly models = { quick: "Haiku 5.5", balanced: "Sonnet 5.5", thorough: "Opus 5.5" };
  readonly sessions: FakeSession[] = [];
  readonly turns: FakeTurn[] = [];
  ignoresInterrupt = false;
  openFailure: CommanderFailure | null = null;
  private waiting: FakeTurn[] = [];
  private takers: Array<(turn: FakeTurn) => void> = [];
  installed() {
    return true;
  }
  async open(options: EngineOptions) {
    if (this.openFailure) throw new EngineFailure(this.openFailure);
    const session = new FakeSession(this, options);
    this.sessions.push(session);
    return session;
  }
  received(turn: FakeTurn) {
    this.turns.push(turn);
    const taker = this.takers.shift();
    if (taker) taker(turn);
    else this.waiting.push(turn);
  }
  next(): Promise<FakeTurn> {
    const turn = this.waiting.shift();
    return turn ? Promise.resolve(turn) : new Promise((resolve) => this.takers.push(resolve));
  }
}

const DELETE_WEBSITE = { action: "Delete the project Website in Acme?", detail: null, dangerous: true, requests: [{ method: "DELETE" as const, path: "/projects/website" }] };

const tools: CommanderTool[] = [
  { name: "look", description: "Looks.", schema: z.object({ name: z.string() }), readOnly: true, label: (args) => `Looking at ${String(args.name)}`, run: async (args) => ({ found: args.name }) },
  { name: "puzzle", description: "Fails in words.", schema: z.object({}), readOnly: true, label: () => "Puzzling", run: async () => { throw new ToolProblem("No organization is called Globex. Known: Acme."); } },
  { name: "crash", description: "Breaks.", schema: z.object({}), readOnly: true, label: () => { throw new Error("no label"); }, run: async () => { throw new Error("database exploded"); } },
  { name: "big", description: "Says a lot.", schema: z.object({}), readOnly: true, label: () => "Reading", run: async () => "x".repeat(30_000) },
  { name: "slow", description: "Never ends.", schema: z.object({}), readOnly: true, label: () => "Waiting", run: () => new Promise(() => undefined) },
  { name: "delete_website", description: "Deletes.", schema: z.object({}), readOnly: false, label: () => "Deleting", run: async (_args, context) => { context.plan(DELETE_WEBSITE); return { project: "Website" }; } },
  { name: "delete_both", description: "Deletes two.", schema: z.object({}), readOnly: false, label: () => "Deleting", run: async (_args, context) => {
    context.plan(DELETE_WEBSITE);
    context.plan({ ...DELETE_WEBSITE, action: "Delete the project Shop in Acme?", requests: [{ method: "DELETE", path: "/projects/shop" }] });
    return null;
  } },
  { name: "remember", description: "Remembers.", schema: z.object({ line: z.string() }), readOnly: false, label: () => "Remembering", run: async (args, context) => {
    const memory = await context.files.read("memory");
    await context.files.write("memory", `${memory.content}\n- ${String(args.line)}\n`, memory.hash, "commander");
    return { remembered: true };
  } },
  { name: "show", description: "Shows.", schema: z.object({}), readOnly: true, looksUp: () => false, label: () => "Opening", run: async (_args, context) => { context.show("/ACM/dashboard"); return null; } },
  { name: "either", description: "Reads or changes.", schema: z.object({ change: z.boolean() }), readOnly: false, looksUp: (args) => args.change !== true, label: () => "Either", run: async () => null },
  { name: "resume", description: "Resumes.", schema: z.object({}), readOnly: false, label: () => "Resuming Friday", run: async (_args, context) => (await context.api.request("POST", "/agents/friday/resume", {})).body },
  { name: "stop_all", description: "Stops.", schema: z.object({}), readOnly: false, label: () => "Stopping everything", run: async (_args, context) => (await context.api.request("POST", "/companies/acme/emergency-stop", {})).body },
];

const cleanup: Array<{ root: string; commander: Commander }> = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const { root, commander } of cleanup.splice(0)) {
    await commander.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

async function setup() {
  const root = await mkdtemp(path.join(os.tmpdir(), "commander-"));
  const engine = new FakeEngine();
  const requests: Array<{ method: string; path: string }> = [];
  let respond = (method: string, _path: string): ApiAnswer | Promise<ApiAnswer> => ({ status: 200, body: method === "GET" ? { name: "Acme" } : {} });
  const api = { request: async (method: string, requestPath: string) => { requests.push({ method, path: requestPath }); return respond(method, requestPath); } };
  const situation = { text: "Acme (ACM): 3 agents, all idle.", describe: vi.fn(async (): Promise<string> => situation.text) };
  const warn = vi.fn();
  const logOwnChange = vi.fn(async (_persona: CommanderPersona, _file: CommanderFile) => undefined);
  let tokens = 0;
  const log = createConversationLog(path.join(root, "conversation"), () => new Date());
  const commander = new Commander({
    engines: [engine],
    files: createFileStore({ root, now: () => new Date() }),
    settings: createSettingsStore(path.join(root, "settings.json")),
    log,
    api: { wisp: api, ultron: api },
    tools,
    situation,
    folder: path.join(root, "work"),
    toolsUrl: "http://127.0.0.1:9/mcp/commander",
    now: () => new Date(),
    newId: randomUUID,
    newToken: () => `secret-${++tokens}`,
    logOwnChange,
    warn,
  });
  cleanup.push({ root, commander });
  const ask = (text: string, persona: CommanderPersona = "wisp", id = randomUUID()) =>
    commander.ask({ id, text, persona, companyId: null, path: null, named: true });
  /** The open microphone heard it, without the name. */
  const overhear = (text: string) => commander.ask({ id: randomUUID(), text, persona: "wisp", companyId: null, path: null, named: false });
  const follow = async (id: string) => {
    const events: CommanderEvent[] = [];
    const following = await commander.follow(id, (event) => events.push(event));
    return { events, ...following };
  };
  /** Asks and answers with `answer`; resolves with the turn the engine got. */
  const exchange = async (text: string, answer = "Very good.", persona: CommanderPersona = "wisp") => {
    const asked = await ask(text, persona);
    const turn = await engine.next();
    turn.listener.text(answer);
    const following = await follow(asked.id);
    turn.settle({ kind: "done" });
    await following.ended;
    return { turn, exchange: (following.events.at(-1) as Extract<CommanderEvent, { type: "exchange" }>).exchange };
  };
  return { root, engine, commander, requests, situation, warn, logOwnChange, log, ask, overhear, follow, exchange, setRespond: (next: typeof respond) => { respond = next; } };
}

const lastExchange = (events: CommanderEvent[]) => (events.at(-1) as Extract<CommanderEvent, { type: "exchange" }>).exchange;

describe("asking the commander", () => {
  it("answers at once with the exchange and streams the answer to whoever follows it", async () => {
    const c = await setup();
    const asked = await c.ask("How are things?");
    expect(asked).toMatchObject({ status: "working", question: "How are things?", answer: "", persona: "wisp" });
    const following = await c.follow(asked.id);
    const turn = await c.engine.next();
    expect(turn.message).toMatch(/^\[\w+day \d+ \w+ \d{4}, \d\d:\d\d, .+\]/);
    expect(turn.message.endsWith("The operator says:\nHow are things?")).toBe(true);
    turn.listener.text("All ");
    turn.listener.paragraph();
    turn.listener.text("quiet.");
    turn.settle({ kind: "done" });
    await following.ended;
    expect(following.events.map((event) => event.type)).toEqual(["exchange", "text", "text", "exchange"]);
    expect(lastExchange(following.events)).toMatchObject({ status: "done", answer: "All \n\nquiet." });
    expect(lastExchange(following.events).finishedAt).not.toBeNull();
    await vi.waitFor(async () => expect((await c.log.find(asked.id))?.status).toBe("done"));
    const lines = (await readFile(path.join(c.root, "conversation", `${asked.startedAt.slice(0, 7)}.jsonl`), "utf8")).trim().split("\n");
    expect(lines.map((line) => JSON.parse(line).exchange.status)).toEqual(["waiting", "done"]);
  });

  it("treats the same id twice as the same question, also after it was answered", async () => {
    const c = await setup();
    const id = randomUUID();
    const first = await c.ask("Hello", "wisp", id);
    expect((await c.ask("Hello", "wisp", id)).id).toBe(first.id);
    const turn = await c.engine.next();
    const following = await c.follow(id);
    turn.settle({ kind: "done" });
    await following.ended;
    expect((await c.ask("Hello", "wisp", id)).status).toBe("done");
    expect(c.engine.turns).toHaveLength(1);
  });

  it("asks once when the same question arrives twice at the same moment", async () => {
    const c = await setup();
    const id = randomUUID();
    const both = await Promise.all([c.ask("Hello", "wisp", id), c.ask("Hello", "wisp", id)]);
    expect(both.map((exchange) => exchange.id)).toEqual([id, id]);
    expect((await c.commander.state()).open).toEqual([id]);
    (await c.engine.next()).settle({ kind: "done" });
    await (await c.follow(id)).ended;
    expect(c.engine.turns).toHaveLength(1);
  });

  it("answers one question at a time and refuses a sixth that would wait", async () => {
    const c = await setup();
    const first = await c.ask("One");
    const waiting = [];
    for (const word of ["Two", "Three", "Four", "Five", "Six"]) waiting.push(await c.ask(word));
    expect(waiting.map((exchange) => exchange.status)).toEqual(["waiting", "waiting", "waiting", "waiting", "waiting"]);
    await expect(c.ask("Seven")).rejects.toBeInstanceOf(CommanderBusy);
    expect((await c.commander.state()).open).toEqual([first.id, ...waiting.map((exchange) => exchange.id)]);
    (await c.engine.next()).settle({ kind: "done" });
    const second = await c.engine.next();
    expect(second.message).toContain("The operator says:\nTwo");
  });

  it("gives an exchange that is over as one line, from the log too, and does not know an unknown one", async () => {
    const c = await setup();
    const { exchange } = await c.exchange("Hello", "Good afternoon, sir.");
    const again = await c.follow(exchange.id);
    expect(again.events).toEqual([{ type: "exchange", exchange }]);
    await expect(c.commander.follow(randomUUID(), () => undefined)).rejects.toBeInstanceOf(CommanderNotFound);
    await expect(c.commander.stop(randomUUID())).rejects.toBeInstanceOf(CommanderNotFound);
  });

  it("says every 15 seconds that the connection still stands", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const c = await setup();
    const asked = await c.ask("Hello");
    const following = await c.follow(asked.id);
    await c.engine.next();
    vi.advanceTimersByTime(15_000);
    expect(following.events.at(-1)).toEqual({ type: "alive" });
  });

  it("goes on answering when the one who follows goes away", async () => {
    const c = await setup();
    const asked = await c.ask("Hello");
    const following = await c.follow(asked.id);
    const turn = await c.engine.next();
    following.leave();
    turn.listener.text("Still here.");
    turn.settle({ kind: "done" });
    const later = await c.follow(asked.id);
    await later.ended;
    expect(lastExchange(later.events)).toMatchObject({ status: "done", answer: "Still here." });
    expect(following.events.map((event) => event.type)).toEqual(["exchange"]);
  });
});

describe("words heard without the name", () => {
  it("says nothing to what was meant for somebody else, and keeps nothing of it", async () => {
    const c = await setup();
    const asked = await c.overhear("And now the weather for tomorrow.");
    const following = await c.follow(asked.id);
    const turn = await c.engine.next();
    expect(turn.message).toContain("without your name");
    expect(turn.message.endsWith("\nAnd now the weather for tomorrow.")).toBe(true);
    expect(turn.message).not.toContain("The operator says:");
    turn.listener.text("[not for");
    turn.listener.text(" me]");
    expect((await c.follow(asked.id)).events).toEqual([{ type: "exchange", exchange: expect.objectContaining({ status: "working", answer: "" }) }]);
    turn.settle({ kind: "done" });
    await following.ended;
    expect(following.events.map((event) => event.type)).toEqual(["exchange", "exchange"]);
    expect(lastExchange(following.events)).toMatchObject({ status: "overheard", answer: "", failure: null });
    // A page that lost the connection just then still learns how it ended.
    expect(lastExchange((await c.follow(asked.id)).events).status).toBe("overheard");
    expect((await c.commander.state()).open).toEqual([]);

    const { turn: next } = await c.exchange("Which agents are stuck?");
    expect(next.message).toContain("The operator says:\nWhich agents are stuck?");
    const { exchanges } = await c.commander.conversation({ limit: 10 });
    expect(exchanges.map((exchange) => exchange.question)).toEqual(["Which agents are stuck?"]);
    expect(await readFile(path.join(c.root, "conversation", `${asked.startedAt.slice(0, 7)}.jsonl`), "utf8")).not.toContain("weather");
  });

  it("answers what was meant for it like any other question", async () => {
    const c = await setup();
    const asked = await c.overhear("And what needs me?");
    const following = await c.follow(asked.id);
    const turn = await c.engine.next();
    turn.listener.text("Not");
    expect(following.events).toHaveLength(1);
    turn.listener.text("hing needs you");
    expect(following.events.at(-1)).toEqual({ type: "text", text: "Nothing needs you" });
    turn.listener.text(" today.");
    turn.settle({ kind: "done" });
    await following.ended;
    expect(lastExchange(following.events)).toMatchObject({ status: "done", question: "And what needs me?", answer: "Nothing needs you today." });
    await vi.waitFor(async () => expect(await c.log.find(asked.id)).toMatchObject({ status: "done", question: "And what needs me?" }));
  });

  it("lets an action wait for the operator's word until the words prove to be for the commander", async () => {
    const c = await setup();
    const raise = async () => {
      const asked = await c.ask("Delete the Website project");
      const turn = await c.engine.next();
      await c.commander.callTool("delete_website", {});
      turn.settle({ kind: "done" });
      await (await c.follow(asked.id)).ended;
      return (await c.commander.state()).confirmations[0]!.id;
    };
    const waits = async () => (await c.commander.state()).confirmations.map((confirmation) => confirmation.id);
    const first = await raise();
    const talk = await c.overhear("Pass me the salt, please.");
    const turn = await c.engine.next();
    expect(await waits()).toEqual([first]);
    turn.listener.text("[Not for me].");
    turn.settle({ kind: "done" });
    await (await c.follow(talk.id)).ended;
    expect(await waits()).toEqual([first]);
    await c.commander.decide({ id: randomUUID(), confirmationIds: [first], agreed: true, persona: "wisp", companyId: null, path: null });
    expect(c.requests).toContainEqual({ method: "DELETE", path: "/projects/website" });
    (await c.engine.next()).settle({ kind: "done" });

    // What it looks up proves nothing yet; its answer does, and so does what it opens or stops.
    for (const prove of [(answer: FakeTurn) => answer.listener.text("Four tasks."), () => c.commander.callTool("show", {}), () => c.commander.callTool("stop_all", {})]) {
      const second = await raise();
      await c.overhear("How many tasks does it have?");
      const answer = await c.engine.next();
      await c.commander.callTool("look", { name: "Acme" });
      expect(await waits()).toEqual([second]);
      await prove(answer);
      expect(await waits()).toEqual([]);
      answer.settle({ kind: "done" });
    }
  });

  it("may look something up first and then find that the words were for somebody else", async () => {
    const c = await setup();
    const asked = await c.overhear("Is Friday still coming to dinner?");
    const following = await c.follow(asked.id);
    const turn = await c.engine.next();
    expect(await c.commander.callTool("look", { name: "Friday" })).toMatchObject({ isError: false });
    turn.listener.text("[not for me]");
    turn.settle({ kind: "done" });
    await following.ended;
    expect(following.events.map((event) => event.type)).toEqual(["exchange", "step", "step", "exchange"]);
    expect(lastExchange(following.events)).toMatchObject({ status: "overheard", answer: "" });
    expect(await c.log.find(asked.id)).toBeNull();
  });

  it("changes nothing on them until the operator says yes", async () => {
    const c = await setup();
    await c.exchange("Is anybody stuck?", "Friday is paused. Shall I resume it?");
    const { requests, commander, engine } = c;
    const changes = () => requests.filter(({ method }) => method !== "GET");

    // Heard in the room, and no yes, whatever the model makes of it.
    await c.overhear("Come on.");
    const vague = await engine.next();
    expect(vague.message).toContain("change");
    expect(await commander.callTool("resume", {})).toEqual({ text: expect.stringContaining("without your name"), isError: true });
    expect(await commander.callTool("remember", { line: "Friday likes tea" })).toEqual({ text: expect.stringContaining("without your name"), isError: true });
    expect(changes()).toEqual([]);
    expect((await commander.readFiles()).files.find((file) => file.id === "memory")?.content).not.toContain("tea");
    vague.listener.text("Shall I resume Friday?");
    vague.settle({ kind: "done" });

    const asked = await c.overhear("Yes, resume it.");
    const agreed = await engine.next();
    expect(agreed.message.endsWith("\nYes, resume it.")).toBe(true);
    expect(await commander.callTool("resume", {})).toMatchObject({ isError: false });
    expect(changes()).toEqual([{ method: "POST", path: "/agents/friday/resume" }]);
    agreed.listener.text("Friday is back at work.");
    agreed.settle({ kind: "done" });
    await (await c.follow(asked.id)).ended;

    // A yes to nothing is none.
    await c.overhear("Yes, I know.");
    await engine.next();
    expect(await commander.callTool("resume", {})).toMatchObject({ isError: true });
    expect(changes()).toHaveLength(1);
  });

  it("stops work on them at once, and still puts before the operator what always waits for them", async () => {
    const c = await setup();
    const asked = await c.overhear("Stop them all.");
    const turn = await c.engine.next();
    expect(await c.commander.callTool("stop_all", {})).toMatchObject({ isError: false });
    expect(c.requests).toContainEqual({ method: "POST", path: "/companies/acme/emergency-stop" });
    // From then on it is on record, even if WispOS ends before the answer.
    await vi.waitFor(async () => expect(await c.log.find(asked.id)).toMatchObject({ question: "Stop them all." }));
    expect(await c.commander.callTool("delete_website", {})).toMatchObject({ isError: false });
    expect((await c.commander.state()).confirmations).toEqual([expect.objectContaining({ action: "Delete the project Website in Acme?" })]);
    turn.settle({ kind: "done" });
    await (await c.follow(asked.id)).ended;
    expect((await c.commander.state()).confirmations).toHaveLength(1);
  });

  it("keeps nothing of words that were stopped before anybody knew who they were for", async () => {
    const c = await setup();
    const asked = await c.overhear("And then she said to him");
    await c.engine.next();
    expect(await c.commander.stop(asked.id)).toMatchObject({ status: "stopped", answer: "" });
    expect(await c.log.find(asked.id)).toBeNull();
  });

  it("says why when it cannot tell", async () => {
    const c = await setup();
    c.engine.openFailure = { code: "signed_out", engine: "claude", message: "Claude is signed out.", retryAt: null };
    const asked = await c.overhear("And what needs me?");
    const following = await c.follow(asked.id);
    await following.ended;
    expect(lastExchange(following.events)).toMatchObject({ status: "failed", failure: { code: "signed_out" } });
  });
});

describe("stopping", () => {
  it("takes a waiting question out of the queue before it is asked", async () => {
    const c = await setup();
    const first = await c.ask("One");
    const second = await c.ask("Two");
    expect(await c.commander.stop(second.id)).toMatchObject({ status: "stopped" });
    (await c.engine.next()).settle({ kind: "done" });
    await (await c.follow(first.id)).ended;
    expect((await c.commander.state()).open).toEqual([]);
    expect(c.engine.turns).toHaveLength(1);
  });

  it("interrupts the answer, keeps what was said, and the next question works", async () => {
    const c = await setup();
    const asked = await c.ask("Tell me everything");
    const turn = await c.engine.next();
    turn.listener.text("Well, sir");
    expect(await c.commander.stop(asked.id)).toMatchObject({ status: "stopped", answer: "Well, sir", failure: null });
    const { exchange } = await c.exchange("And now?");
    expect(exchange.status).toBe("done");
    expect(c.engine.sessions).toHaveLength(1);
  });

  it("ends the process when the engine does not stop within 5 seconds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const c = await setup();
    c.engine.ignoresInterrupt = true;
    const asked = await c.ask("Tell me everything");
    const turn = await c.engine.next();
    const stopping = c.commander.stop(asked.id);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await stopping).toMatchObject({ status: "stopped" });
    expect(turn.session.closed).toBe(true);
    await c.ask("Again");
    await c.engine.next();
    expect(c.engine.sessions).toHaveLength(2);
  });

  it("fails an answer when nothing came for two minutes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const c = await setup();
    const asked = await c.ask("Hello");
    const turn = await c.engine.next();
    await vi.advanceTimersByTimeAsync(60_000);
    turn.listener.text("Hm");
    await vi.advanceTimersByTimeAsync(119_000);
    expect(turn.session.current).toBe(turn);
    await vi.advanceTimersByTimeAsync(1_000);
    const following = await c.follow(asked.id);
    await following.ended;
    expect(lastExchange(following.events)).toMatchObject({ status: "failed", failure: { code: "failed", message: "No answer came for two minutes, so it was stopped." } });
  });
});

describe("the session", () => {
  it("replaces a process that died before it said anything, once and unnoticed", async () => {
    const c = await setup();
    const asked = await c.ask("Hello");
    const first = await c.engine.next();
    first.session.die();
    const second = await c.engine.next();
    expect(second.session).not.toBe(first.session);
    expect(second.message).toContain("The operator says:\nHello");
    second.listener.text("Here, sir.");
    second.settle({ kind: "done" });
    const following = await c.follow(asked.id);
    await following.ended;
    expect(lastExchange(following.events)).toMatchObject({ status: "done", answer: "Here, sir." });
  });

  it("never repeats a question once something of the answer appeared", async () => {
    const c = await setup();
    const asked = await c.ask("Hello");
    const turn = await c.engine.next();
    turn.listener.toolStarted("tool-1", "WebSearch");
    turn.session.die();
    const following = await c.follow(asked.id);
    await following.ended;
    expect(lastExchange(following.events)).toMatchObject({ status: "failed", failure: GONE, steps: [{ label: "Searching the web", status: "failed" }] });
    expect(c.engine.turns).toHaveLength(1);
  });

  it("keeps one session and opens a new one when the level, a soul, the persona or a memory somebody else wrote changes", async () => {
    const c = await setup();
    await c.exchange("One");
    await c.exchange("Two");
    expect(c.engine.sessions).toHaveLength(1);
    expect(c.engine.sessions[0]!.options).toMatchObject({ level: "balanced", tools: { token: "secret-1" }, folder: path.join(c.root, "work") });
    expect(c.engine.sessions[0]!.options.instructions).toMatch(/^# wisp\/SOUL\.md\n\n# Wisp[\s\S]*# AGENTS\.md[\s\S]*# MEMORY\.md/);

    await c.commander.updateSettings({ level: "thorough" });
    const { turn } = await c.exchange("Three");
    expect(c.engine.sessions).toHaveLength(2);
    expect(c.engine.sessions[0]!.closed).toBe(true);
    expect(turn.session.options.level).toBe("thorough");
    expect(turn.message).toMatch(/^\[What was said before, earlier in this conversation\]\nOperator: One\nWisp: Very good\.\n\nOperator: Two/);

    const soul = (await c.commander.readFiles()).files.find((file) => file.id === "soul-wisp")!;
    await c.commander.writeFile("soul-wisp", `${soul.content}\n- Speaks softly.\n`, soul.hash);
    await c.exchange("Four");
    expect(c.engine.sessions).toHaveLength(3);
    expect(c.engine.sessions[2]!.options.instructions).toContain("- Speaks softly.");

    await c.exchange("Five", "Ultron here.", "ultron");
    expect(c.engine.sessions).toHaveLength(4);
    expect(c.engine.sessions[3]!.options.instructions).toMatch(/^# ultron\/SOUL\.md/);

    const memory = (await c.commander.readFiles()).files.find((file) => file.id === "memory")!;
    await c.commander.writeFile("memory", `${memory.content}\n- The operator likes tea.\n`, memory.hash);
    await c.exchange("Six", "Noted.", "ultron");
    expect(c.engine.sessions).toHaveLength(5);
  });

  it("keeps the session when the commander wrote its memory itself", async () => {
    const c = await setup();
    const asked = await c.ask("Remember that I like tea");
    const turn = await c.engine.next();
    expect(await c.commander.callTool("remember", { line: "The operator likes tea." })).toMatchObject({ isError: false });
    turn.settle({ kind: "done" });
    await (await c.follow(asked.id)).ended;
    await c.exchange("And now?");
    expect(c.engine.sessions).toHaveLength(1);
    expect((await c.commander.readFiles()).files.find((file) => file.id === "memory")!.content).toContain("- The operator likes tea.");
  });

  it("opens a new session when the conversation has grown long", async () => {
    const c = await setup();
    const asked = await c.ask("One");
    (await c.engine.next()).settle({ kind: "done", contextTokens: 61_000 });
    await (await c.follow(asked.id)).ended;
    await c.exchange("Two");
    expect(c.engine.sessions).toHaveLength(2);
  });

  it("forgets the talk after a fresh start, and keeps it in the history", async () => {
    const c = await setup();
    await c.exchange("One");
    await c.commander.startFresh();
    const { turn } = await c.exchange("Two");
    expect(c.engine.sessions).toHaveLength(2);
    expect(turn.message).not.toContain("What was said before");
    expect((await c.commander.conversation({ limit: 10 })).exchanges.map((exchange) => exchange.question)).toEqual(["Two", "One"]);
  });

  it("ends the process after 30 minutes without a question", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const c = await setup();
    const { exchange } = await c.exchange("Hello");
    await vi.waitFor(async () => expect((await c.log.find(exchange.id))?.status).toBe("done"));
    await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(29 * 60_000);
    expect(c.engine.sessions[0]!.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(c.engine.sessions[0]!.closed).toBe(true);
  });

  it("starts the engine when the page opens, so the question finds it ready", async () => {
    const c = await setup();
    c.commander.prepare("wisp");
    await vi.waitFor(() => expect(c.engine.sessions).toHaveLength(1));
    await c.exchange("Hello");
    expect(c.engine.sessions).toHaveLength(1);
  });

  it("says why when the engine cannot start", async () => {
    const c = await setup();
    c.engine.openFailure = { code: "signed_out", engine: "claude", message: "Claude is signed out on this computer.", retryAt: null };
    const asked = await c.ask("Hello");
    const following = await c.follow(asked.id);
    await following.ended;
    expect(lastExchange(following.events)).toMatchObject({ status: "failed", failure: c.engine.openFailure });
  });

  it("tells the situation only when it changed, and goes on without it when it is slow", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const c = await setup();
    expect((await c.exchange("One")).turn.message).toContain("[Situation of all organizations]\nAcme (ACM): 3 agents, all idle.");
    expect((await c.exchange("Two")).turn.message).not.toContain("[Situation");
    c.situation.text = "Acme (ACM): Friday is working on ACM-12.";
    expect((await c.exchange("Three")).turn.message).toContain("Friday is working on ACM-12.");
    c.situation.describe.mockImplementationOnce(() => new Promise(() => undefined));
    await c.ask("Four");
    await vi.waitFor(() => expect(c.situation.describe).toHaveBeenCalledTimes(4));
    await vi.advanceTimersByTimeAsync(1_500);
    expect((await c.engine.next()).message).not.toContain("[Situation");
  });

  it("names the organization and page on screen", async () => {
    const c = await setup();
    await c.commander.ask({ id: randomUUID(), text: "What is this?", persona: "wisp", companyId: randomUUID(), path: "/ACM/issues", named: true });
    expect((await c.engine.next()).message).toContain("[On screen: Acme, page /ACM/issues]");
  });
});

describe("tools", () => {
  async function answering() {
    const c = await setup();
    const asked = await c.ask("Do things");
    const turn = await c.engine.next();
    const following = await c.follow(asked.id);
    return { ...c, asked, turn, following };
  }

  it("accepts only the secret of the open session", async () => {
    const c = await setup();
    expect(c.commander.currentToken()).toBeNull();
    await c.exchange("Hello");
    expect(c.commander.currentToken()).toBe(c.engine.sessions[0]!.options.tools.token);
  });

  it("reports a step with the tool's label and answers in compact JSON", async () => {
    const c = await answering();
    expect(await c.commander.callTool("look", { name: "Acme" })).toEqual({ text: '{"found":"Acme"}', isError: false });
    const steps = c.following.events.filter((event) => event.type === "step");
    expect(steps.map((event) => event.type === "step" && [event.step.label, event.step.status])).toEqual([["Looking at Acme", "running"], ["Looking at Acme", "done"]]);
  });

  it("marks the steps that only look something up", async () => {
    const c = await answering();
    await c.commander.callTool("look", { name: "Acme" });
    await c.commander.callTool("resume", {});
    await c.commander.callTool("show", {});
    await c.commander.callTool("either", { change: false });
    await c.commander.callTool("either", { change: true });
    const turn = c.engine.turns.at(-1)!;
    turn.listener.toolStarted("tool-1", "WebSearch");
    turn.listener.toolStarted("tool-2", "Calculator");
    const started = c.following.events.flatMap((event) => event.type === "step" && event.step.status === "running" ? [event.step] : []);
    expect(started.map((step) => [step.label, step.looksUp])).toEqual([
      ["Looking at Acme", true], ["Resuming Friday", false], ["Opening", false], ["Either", true], ["Either", false], ["Searching the web", true], ["Using Calculator", false],
    ]);
  });

  it("gives the model what it can put right, and nothing of an unexpected failure", async () => {
    const c = await answering();
    expect(await c.commander.callTool("puzzle", {})).toEqual({ text: "No organization is called Globex. Known: Acme.", isError: true });
    expect((await c.commander.callTool("look", { name: 5 })).text).toMatch(/^The arguments do not fit, so nothing was done: name: /);
    expect(await c.commander.callTool("crash", {})).toEqual({ text: "That did not work.", isError: true });
    expect(c.warn).toHaveBeenCalledWith(expect.objectContaining({ tool: "crash" }), expect.any(String));
    expect(await c.commander.callTool("missing", {})).toEqual({ text: "There is no tool named missing.", isError: true });
  });

  it("cuts a long result and says so", async () => {
    const c = await answering();
    const { text } = await c.commander.callTool("big", {});
    expect(text.length).toBeLessThan(24_300);
    expect(text).toContain("[Cut here: the result was longer than 24,000 characters.");
  });

  it("gives up on a tool after 45 seconds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const c = await answering();
    const call = c.commander.callTool("slow", {});
    await vi.advanceTimersByTimeAsync(45_000);
    expect(await call).toEqual({ text: "This took longer than 45 seconds and may still finish. Look before you try it again.", isError: true });
  });

  it("does nothing when no question is being answered", async () => {
    const c = await setup();
    expect(await c.commander.callTool("look", { name: "Acme" })).toEqual({ text: "No question is being answered right now, so nothing was done.", isError: true });
  });

  it("opens a page on the operator's screen", async () => {
    const c = await answering();
    await c.commander.callTool("show", {});
    expect(c.following.events).toContainEqual({ type: "show", path: "/ACM/dashboard" });
  });
});

describe("what it writes into its own files", () => {
  it("shows in the activity, under the name it goes by", async () => {
    const c = await setup();
    await c.ask("Remember that Acme ships on Fridays", "ultron");
    const turn = await c.engine.next();
    expect((await c.commander.callTool("remember", { line: "Acme ships on Fridays." })).isError).toBe(false);
    expect(c.logOwnChange).toHaveBeenCalledExactlyOnceWith("ultron", expect.objectContaining({ id: "memory", path: "MEMORY.md", content: expect.stringContaining("Acme ships on Fridays.") }));

    // What was written stays written.
    c.logOwnChange.mockRejectedValueOnce(new Error("database is away"));
    expect((await c.commander.callTool("remember", { line: "Globex ships on Mondays." })).isError).toBe(false);
    expect(c.warn).toHaveBeenCalledTimes(1);
    turn.settle({ kind: "done" });

    // What the operator saves, the route writes down.
    const memory = (await c.commander.readFiles()).files.find((file) => file.id === "memory")!;
    await c.commander.writeFile("memory", "# Memory\n- Tea at four.\n", memory.hash);
    expect(c.logOwnChange).toHaveBeenCalledTimes(2);
  });
});

describe("the operator's word", () => {
  async function planned(tool = "delete_website") {
    const c = await setup();
    const asked = await c.ask("Get rid of the website project");
    const turn = await c.engine.next();
    const following = await c.follow(asked.id);
    const result = await c.commander.callTool(tool, {});
    turn.listener.text("That removes the Website project. Shall I?");
    turn.settle({ kind: "done" });
    await following.ended;
    return { ...c, asked, result, events: following.events, confirmations: (await c.commander.state()).confirmations };
  }

  it("puts the action before the operator and tells the model that nothing happened yet", async () => {
    const c = await planned();
    expect(JSON.parse(c.result.text)).toMatchObject({ waitingForOperator: ["Delete the project Website in Acme?"], note: expect.stringContaining("Nothing has happened yet"), result: { project: "Website" } });
    expect(c.confirmations).toEqual([{ id: expect.any(String), action: "Delete the project Website in Acme?", detail: null, dangerous: true, decision: null }]);
    expect(c.events).toContainEqual({ type: "confirmation", confirmation: c.confirmations[0] });
    expect(c.requests.filter((request) => request.method === "DELETE")).toEqual([]);
  });

  it("carries out what the operator agreed to and lets the model report", async () => {
    const c = await planned();
    const decided = await c.commander.decide({ id: randomUUID(), confirmationIds: [c.confirmations[0]!.id], agreed: true, persona: "wisp", companyId: null, path: null });
    expect(c.requests.filter((request) => request.method === "DELETE")).toEqual([{ method: "DELETE", path: "/projects/website" }]);
    expect(decided.exchange).toMatchObject({ question: null, steps: [{ label: "Delete the project Website in Acme", status: "done" }] });
    const turn = await c.engine.next();
    expect(turn.message).toContain("[The operator agreed, and WispOS carried it out]\nDone: Delete the project Website in Acme.");
    turn.listener.text("The Website project is gone, sir.");
    turn.settle({ kind: "done" });
    const following = await c.follow(decided.exchange!.id);
    await following.ended;
    expect(lastExchange(following.events)).toMatchObject({ status: "done", answer: "The Website project is gone, sir." });
    await vi.waitFor(async () => expect((await c.log.find(c.asked.id))!.confirmations[0]!.decision).toBe("agreed"));
    expect((await c.commander.state()).confirmations).toEqual([]);
  });

  it("carries it out once when the same decision arrives again, at the same moment or later", async () => {
    const c = await planned();
    const decision = { id: randomUUID(), confirmationIds: [c.confirmations[0]!.id], agreed: true, persona: "wisp" as const, companyId: null, path: null };
    const deletes = () => c.requests.filter((request) => request.method === "DELETE");
    let finish!: () => void;
    const slow = new Promise<void>((resolve) => { finish = resolve; });
    c.setRespond(async () => { await slow; return { status: 200, body: {} }; });
    const first = c.commander.decide(decision);
    await vi.waitFor(() => expect(deletes()).toHaveLength(1));
    const second = c.commander.decide(decision);
    finish();
    const decided = [await first, await second, await c.commander.decide(decision)];
    expect(decided.map(({ exchange }) => exchange?.id)).toEqual([decision.id, decision.id, decision.id]);
    expect(deletes()).toHaveLength(1);
  });

  it("drops what a stopped question still wanted to do", async () => {
    const c = await setup();
    const asked = await c.ask("Get rid of the website project");
    await c.engine.next();
    const following = await c.follow(asked.id);
    await c.commander.callTool("delete_website", {});
    const [waiting] = (await c.commander.state()).confirmations;
    expect(await c.commander.stop(asked.id)).toMatchObject({ status: "stopped", confirmations: [{ id: waiting!.id, decision: "lapsed" }] });
    expect(lastExchange(following.events).confirmations[0]!.decision).toBe("lapsed");
    expect((await c.commander.state()).confirmations).toEqual([]);
    const { turn } = await c.exchange("What time is it?");
    expect(turn.message).toContain("Delete the project Website in Acme: dropped");
    expect((await c.log.find(asked.id))!.confirmations[0]!.decision).toBe("lapsed");
  });

  it("reports itself when the engine cannot, since the actions happened", async () => {
    const c = await planned();
    const decided = await c.commander.decide({ id: randomUUID(), confirmationIds: [c.confirmations[0]!.id], agreed: true, persona: "wisp", companyId: null, path: null });
    (await c.engine.next()).settle({ kind: "failed", failure: { code: "limit_reached", engine: "claude", message: "Used up.", retryAt: null } });
    const following = await c.follow(decided.exchange!.id);
    await following.ended;
    expect(lastExchange(following.events)).toMatchObject({ status: "done", failure: null, answer: "Done: Delete the project Website in Acme." });
  });

  it("stops at the first action that fails and says why", async () => {
    const c = await planned("delete_both");
    c.setRespond((method) => (method === "DELETE" ? { status: 403, body: { error: "Only owners can delete projects." } } : { status: 200, body: {} }));
    const decided = await c.commander.decide({ id: randomUUID(), confirmationIds: c.confirmations.map((confirmation) => confirmation.id), agreed: true, persona: "wisp", companyId: null, path: null });
    expect(c.requests.filter((request) => request.method === "DELETE")).toHaveLength(1);
    const turn = await c.engine.next();
    expect(turn.message).toContain("Failed: Delete the project Website in Acme. Only owners can delete projects.\nNot carried out after that failure: Delete the project Shop in Acme.");
    turn.settle({ kind: "failed", failure: { code: "failed", engine: "claude", message: "Claude could not answer.", retryAt: null } });
    const following = await c.follow(decided.exchange!.id);
    await following.ended;
    expect(lastExchange(following.events).answer).toBe("Failed: Delete the project Website in Acme. Only owners can delete projects. Not carried out after that failure: Delete the project Shop in Acme.");
  });

  it("lets a refusal be, and tells the model with the next question", async () => {
    const c = await planned();
    expect(await c.commander.decide({ id: randomUUID(), confirmationIds: [c.confirmations[0]!.id], agreed: false, persona: "wisp", companyId: null, path: null })).toEqual({ exchange: null });
    const { turn } = await c.exchange("Leave it. What time is it?");
    expect(turn.message).toContain("[The operator did not agree to: Delete the project Website in Acme. It was not carried out.]");
    expect(c.requests.filter((request) => request.method === "DELETE")).toEqual([]);
  });

  it("shows a refusal as one from the first moment, also while the disk is slow", async () => {
    const c = await planned();
    const append = c.log.append.bind(c.log);
    let write!: () => void;
    const disk = new Promise<void>((resolve) => { write = resolve; });
    vi.spyOn(c.log, "append").mockImplementation(async (...line) => { await disk; await append(...line); });
    await c.commander.decide({ id: randomUUID(), confirmationIds: [c.confirmations[0]!.id], agreed: false, persona: "wisp", companyId: null, path: null });
    expect((await c.commander.conversation({ limit: 5 })).exchanges[0]!.confirmations[0]!.decision).toBe("refused");
    write();
    await vi.waitFor(async () => expect((await c.log.find(c.asked.id))!.confirmations[0]!.decision).toBe("refused"));
  });

  it("finishes and reports what was agreed to when WispOS stops in the middle of it", async () => {
    const c = await planned();
    const id = randomUUID();
    let finish!: () => void;
    const slow = new Promise<void>((resolve) => { finish = resolve; });
    c.setRespond(async () => { await slow; return { status: 200, body: {} }; });
    const decided = c.commander.decide({ id, confirmationIds: [c.confirmations[0]!.id], agreed: true, persona: "wisp", companyId: null, path: null });
    await vi.waitFor(() => expect(c.requests.some((request) => request.method === "DELETE")).toBe(true));
    const closing = c.commander.close();
    finish();
    await Promise.all([decided, closing]);
    expect(await c.log.find(id)).toMatchObject({ status: "done", answer: "Done: Delete the project Website in Acme." });
  });

  it("drops what waits when the operator asks something else, and refuses a late answer", async () => {
    const c = await planned();
    const { turn } = await c.exchange("What's the capital of Australia?");
    expect(turn.message).toContain("Delete the project Website in Acme: dropped, because the operator went on without answering.");
    expect((await c.log.find(c.asked.id))!.confirmations[0]!.decision).toBe("lapsed");
    await expect(c.commander.decide({ id: randomUUID(), confirmationIds: [c.confirmations[0]!.id], agreed: true, persona: "wisp", companyId: null, path: null }))
      .rejects.toBeInstanceOf(CommanderConflict);
    expect(c.requests.filter((request) => request.method === "DELETE")).toEqual([]);
  });
});
