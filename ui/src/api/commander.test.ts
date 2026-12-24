import type { CommanderEvent, CommanderExchange } from "@paperclipai/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./client";
import { commanderApi } from "./commander";

const exchange = (over: Partial<CommanderExchange> = {}): CommanderExchange => ({
  id: "ex-1", persona: "wisp", question: "What needs me?", answer: "", status: "working", steps: [], confirmations: [],
  failure: null, companyId: null, startedAt: "2026-12-24T14:05:00.000Z", finishedAt: null, ...over,
});

/** A server that sends its stream in these pieces, cut wherever they are cut. */
function serve(...pieces: string[]) {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) controller.enqueue(new TextEncoder().encode(piece));
      controller.close();
    },
  }), { headers: { "Content-Type": "application/x-ndjson" } }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const follow = async () => {
  const events: CommanderEvent[] = [];
  const done = commanderApi.follow("ex-1", (event) => events.push(event), new AbortController().signal);
  return { events, done };
};

afterEach(() => vi.unstubAllGlobals());

describe("following an exchange", () => {
  it("reads every line, however the pieces of the stream are cut, up to the final exchange", async () => {
    const first = JSON.stringify({ type: "exchange", exchange: exchange() });
    const last = JSON.stringify({ type: "exchange", exchange: exchange({ answer: "Nothing needs you.", status: "done" }) });
    const fetch = serve(first.slice(0, 10), `${first.slice(10)}\n{"type":"text","te`, 'xt":"Nothing needs you."}\n\n{"type":"alive"}\n', `${last}\n`);
    const { events, done } = await follow();
    await done;
    expect(events.map((event) => event.type)).toEqual(["exchange", "text", "alive", "exchange"]);
    expect(events[1]).toEqual({ type: "text", text: "Nothing needs you." });
    expect(fetch.mock.calls[0]![0]).toBe("/api/commander/exchanges/ex-1/events");
  });

  it("fails when the stream ends before the exchange is over, so that it is followed again", async () => {
    serve(`${JSON.stringify({ type: "exchange", exchange: exchange() })}\n{"type":"text","text":"Noth`);
    const { events, done } = await follow();
    await expect(done).rejects.toThrow("broke");
    expect(events.map((event) => event.type)).toEqual(["exchange"]);
  });

  it("passes on that the server does not know the exchange", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Not found" }), { status: 404, headers: { "Content-Type": "application/json" } })));
    const { done } = await follow();
    await expect(done).rejects.toBeInstanceOf(ApiError);
    await expect(done).rejects.toMatchObject({ status: 404 });
  });
});
