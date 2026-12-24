import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CommanderExchange } from "@paperclipai/shared";
import { createConversationLog } from "./conversation-log.js";

let folder: string;
let clock: Date;
beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), "commander-log-"));
  clock = new Date("2026-12-24T10:00:00.000Z");
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

let counter = 0;
function exchange(question: string, startedAt: string, patch: Partial<CommanderExchange> = {}): CommanderExchange {
  counter += 1;
  return {
    id: `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`,
    persona: "wisp", question, answer: "", status: "done", steps: [], confirmations: [], failure: null, companyId: null,
    startedAt, finishedAt: startedAt, ...patch,
  };
}

async function answered(log: ReturnType<typeof createConversationLog>, question: string, startedAt: string, answer = `About ${question}`) {
  const started = exchange(question, startedAt, { status: "working", finishedAt: null });
  await log.append(started, "claude");
  const ended = { ...started, status: "done" as const, answer };
  await log.append(ended);
  return ended;
}

describe("the conversation log", () => {
  it("keeps the last line of each exchange, in the order they ended", async () => {
    const log = createConversationLog(folder, () => clock);
    const first = exchange("First", "2026-12-24T09:00:00.000Z", { status: "working", finishedAt: null });
    const second = exchange("Second", "2026-12-24T09:01:00.000Z", { status: "waiting", finishedAt: null });
    await log.append(first);
    await log.append(second);
    await log.append({ ...second, status: "stopped" });
    await log.append({ ...first, status: "done", answer: "Done." });
    expect((await log.page({ limit: 10 })).exchanges.map((entry) => [entry.question, entry.status])).toEqual([["First", "done"], ["Second", "stopped"]]);
    expect(await log.find(first.id)).toMatchObject({ answer: "Done.", status: "done" });
    expect(await log.find("00000000-0000-4000-8000-999999999999")).toBeNull();
  });

  it("reads an exchange that a stop of the server cut off as interrupted", async () => {
    const log = createConversationLog(folder, () => clock);
    const cut = exchange("Cut", "2026-12-24T09:00:00.000Z", { status: "working", finishedAt: null, answer: "Half" });
    await log.append(cut, "codex");
    expect(await log.find(cut.id)).toMatchObject({
      status: "failed", answer: "Half",
      failure: { code: "interrupted", engine: "codex", message: "WispOS stopped before this answer was complete.", retryAt: null },
    });
  });

  it("reads an action that nobody answered before the server stopped as dropped, since nothing can carry it out any more", async () => {
    const log = createConversationLog(folder, () => clock);
    const action = { id: "a1", action: "Delete the project Website in Acme?", detail: null, dangerous: true };
    const asked = exchange("Delete it", "2026-12-24T09:00:00.000Z", { confirmations: [{ ...action, decision: null }, { ...action, id: "a2", decision: "agreed" }] });
    await log.append(asked);
    expect((await log.find(asked.id))!.confirmations.map(({ decision }) => decision)).toEqual(["lapsed", "agreed"]);
    expect((await log.page({ limit: 1 })).exchanges[0]!.confirmations.map(({ decision }) => decision)).toEqual(["lapsed", "agreed"]);
  });

  it("looks for one exchange only in the two newest months, so that a long history costs a question nothing", async () => {
    const log = createConversationLog(folder, () => clock);
    const october = await answered(log, "O", "2026-10-30T09:00:00.000Z");
    const november = await answered(log, "N", "2026-11-30T23:59:00.000Z");
    const december = await answered(log, "D", "2026-12-24T09:00:00.000Z");
    expect(await log.find(december.id)).toMatchObject({ question: "D" });
    expect(await log.find(november.id)).toMatchObject({ question: "N" });
    expect(await log.find(october.id)).toBeNull();
  });

  it("skips a line a crash cut in half, and the next line still reads", async () => {
    const log = createConversationLog(folder, () => clock);
    const before = await answered(log, "Before", "2026-12-24T09:00:00.000Z");
    await appendFile(path.join(folder, "2026-12.jsonl"), '{"exchange":{"id":"broken","sta');
    const after = await answered(log, "After", "2026-12-24T09:05:00.000Z");
    expect((await log.page({ limit: 10 })).exchanges.map((entry) => entry.id)).toEqual([after.id, before.id]);
    expect((await readFile(path.join(folder, "2026-12.jsonl"), "utf8")).split("\n").filter(Boolean)).toHaveLength(5);
  });

  it("pages a month at a time, newest first, across months", async () => {
    const log = createConversationLog(folder, () => clock);
    const november = [await answered(log, "N1", "2026-11-30T09:00:00.000Z"), await answered(log, "N2", "2026-11-30T10:00:00.000Z")];
    const december = [await answered(log, "D1", "2026-12-01T09:00:00.000Z"), await answered(log, "D2", "2026-12-02T09:00:00.000Z")];
    const first = await log.page({ limit: 3 });
    expect(first.exchanges.map((entry) => entry.question)).toEqual(["D2", "D1", "N2"]);
    expect(first.more).toBe(true);
    const second = await log.page({ before: first.exchanges.at(-1)!.id, limit: 3 });
    expect(second).toEqual({ exchanges: [november[0]], more: false });
    expect(december).toHaveLength(2);
  });

  it("gives a new session only what was said since the last fresh start, oldest first", async () => {
    const log = createConversationLog(folder, () => clock);
    await answered(log, "Old", "2026-11-30T09:00:00.000Z");
    await answered(log, "One", "2026-12-24T09:00:00.000Z");
    expect((await log.recent(12)).map((entry) => entry.question)).toEqual(["Old", "One"]);
    await log.startFresh();
    expect(await log.recent(12)).toEqual([]);
    await answered(log, "Two", "2026-12-24T10:01:00.000Z");
    await answered(log, "Three", "2026-12-24T10:02:00.000Z");
    expect((await log.recent(12)).map((entry) => entry.question)).toEqual(["Two", "Three"]);
    expect((await log.recent(1)).map((entry) => entry.question)).toEqual(["Three"]);
    expect((await log.page({ limit: 10 })).exchanges.map((entry) => entry.question)).toEqual(["Three", "Two", "One", "Old"]);
  });

  it("finds exchanges by their words, case and accents aside", async () => {
    const log = createConversationLog(folder, () => clock);
    await answered(log, "What did Zoë do on the login page?", "2026-12-24T09:00:00.000Z", "She fixed it.");
    await answered(log, "And the logo?", "2026-12-24T09:01:00.000Z", "Still blocked.");
    expect((await log.search("zoe LOGIN", 5)).map((entry) => entry.question)).toEqual(["What did Zoë do on the login page?"]);
    expect((await log.search("blocked", 5)).map((entry) => entry.answer)).toEqual(["Still blocked."]);
    expect(await log.search("budget", 5)).toEqual([]);
  });
});
