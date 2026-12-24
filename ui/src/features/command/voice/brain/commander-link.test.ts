import type { CommanderExchange } from "@paperclipai/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/api/client";
import { CommanderLink } from "./commander-link";
import { FakeCommander } from "./fake-commander";

let server: FakeCommander;
let link: CommanderLink;
let seen: CommanderExchange[];
let shown: string[];
let lost: string[];
let reachable: boolean[];

const wait = (milliseconds: number) => vi.advanceTimersByTimeAsync(milliseconds);
const last = () => seen[seen.length - 1];
const question = { id: "11111111-1111-4111-8111-111111111111", text: "What needs me?", persona: "wisp" as const, companyId: null, path: "/ACM/command", named: true };

beforeEach(() => {
  vi.useFakeTimers();
  server = new FakeCommander();
  seen = [];
  shown = [];
  lost = [];
  reachable = [];
  link = new CommanderLink(server, {
    onExchange: (exchange) => seen.push(exchange),
    onShow: (id, path) => shown.push(`${id} ${path}`),
    onLost: (id) => lost.push(id),
    onReachable: (value) => reachable.push(value),
  });
});

afterEach(() => {
  link.stop();
  vi.useRealTimers();
});

describe("the link to the commander", () => {
  it("asks, then follows the answer as it is written", async () => {
    await link.ask(question);
    server.step({ id: "s1", label: "Reading the tasks of Acme", status: "running" });
    server.write("Two tasks ");
    server.write("need you.");
    server.show("/ACM/issues");
    server.end();
    await wait(0);
    expect(server.asked).toEqual([question]);
    expect(last()).toMatchObject({ answer: "Two tasks need you.", status: "done", steps: [{ label: "Reading the tasks of Acme" }] });
    expect(shown).toEqual([`${question.id} /ACM/issues`]);
  });

  it("follows again after a broken connection, and takes the first line for all of it", async () => {
    await link.ask(question);
    server.write("Two tasks ");
    server.cut();
    server.write("need you.");
    await wait(499);
    expect(server.follows).toHaveLength(1);
    await wait(1);
    expect(server.follows).toHaveLength(2);
    expect(last()?.answer).toBe("Two tasks need you.");
    expect(reachable).toEqual([]);
  });

  it("tries after half a second, one, two, then every five, and says once that WispOS does not answer", async () => {
    await link.ask(question);
    server.down = true;
    server.cut();
    for (const [after, follows] of [[500, 2], [1_000, 3], [2_000, 4], [5_000, 5], [5_000, 6]] as const) {
      await wait(after);
      expect(server.follows).toHaveLength(follows);
    }
    expect(reachable).toEqual([false]);
    server.down = false;
    await wait(5_000);
    expect(reachable).toEqual([false, true]);
    server.end();
    await wait(0);
    expect(last()?.status).toBe("done");
  });

  it("asks again with the same id when the question may not have arrived", async () => {
    server.down = true;
    const asking = link.ask(question);
    await wait(1_500);
    server.down = false;
    await wait(2_000);
    await asking;
    expect(server.exchanges.size).toBe(1);
    expect(server.follows).toEqual([question.id]);
  });

  it("stops trying when the question is stopped, and never sends it afterwards", async () => {
    server.down = true;
    const stop = new AbortController();
    const asking = link.ask(question, stop.signal);
    await wait(700);
    stop.abort();
    await expect(asking).rejects.toMatchObject({ name: "AbortError" });
    server.down = false;
    await wait(10_000);
    expect(server.asked).toEqual([]);
  });

  it("lets an attempt under way finish after a Stop, so that it is known that the server has the question", async () => {
    let arrive!: () => void;
    const take = server.ask;
    server.ask = vi.fn((input) => new Promise<CommanderExchange>((resolve) => { arrive = () => resolve(take(input)); }));
    const stop = new AbortController();
    const asking = link.ask(question, stop.signal);
    stop.abort();
    arrive();
    await asking;
    expect(last()?.id).toBe(question.id);
  });

  it("sends a decision again under the same id after a broken connection", async () => {
    server.down = true;
    const decision = { id: question.id, confirmationIds: ["c0000000-0000-4000-8000-000000000001"], agreed: false, persona: "wisp" as const, companyId: null, path: "/ACM/command" };
    const deciding = link.decide(decision);
    await wait(1_500);
    server.down = false;
    await wait(2_000);
    await expect(deciding).resolves.toEqual({ exchange: null });
    expect(server.decided).toEqual([decision]);
  });

  it("does not ask again when the server refused the question", async () => {
    server.refuse = new ApiError("Too many questions wait.", 429, { error: "Too many questions wait." });
    await expect(link.ask(question)).rejects.toMatchObject({ status: 429 });
    await wait(10_000);
    expect(server.asked).toHaveLength(1);
  });

  it("says when the server no longer knows the exchange", async () => {
    await link.ask(question);
    server.forget();
    await wait(500);
    expect(lost).toEqual([question.id]);
    await wait(10_000);
    expect(server.follows).toHaveLength(2);
  });

  it("takes a connection that stays silent for a dead one", async () => {
    await link.ask(question);
    await wait(40_000);
    await wait(500);
    expect(server.follows).toHaveLength(2);
  });

  it("lets go of everything when the view closes", async () => {
    await link.ask(question);
    server.down = true;
    const asking = link.ask({ ...question, id: "22222222-2222-4222-8222-222222222222" });
    link.stop();
    await expect(asking).rejects.toMatchObject({ name: "AbortError" });
    server.cut(question.id);
    await wait(30_000);
    expect(server.follows).toEqual([question.id]);
  });
});
