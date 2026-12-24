import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { actingThrough } from "../../../services/acting-through.js";
import { createOperatorApi } from "./operator-api.js";

function router() {
  const api = express.Router();
  api.get("/who", async (req, res) => {
    await new Promise((resolve) => setImmediate(resolve));
    res.json({ actor: req.actor, through: actingThrough() });
  });
  api.post("/echo", (req, res) => res.status(201).json(req.body));
  api.delete("/things/:id", (_req, res) => { res.status(409).json({ error: "The thing is still in use by Ada." }); });
  api.get("/broken", () => { throw new Error("database gone"); });
  api.get("/picture", (_req, res) => { res.type("image/png").send(Buffer.from([137, 80, 78, 71])); });
  api.get("/forever", () => { /* never answers */ });
  api.get("/commander/files", (_req, res) => { res.json({ soul: "secret" }); });
  return api;
}

describe("the operator API", () => {
  afterEach(() => vi.useRealTimers());

  it("calls the router as the operator, in the commander's name, and the name is gone afterwards", async () => {
    const api = createOperatorApi(router(), {}, "Ultron");
    const answer = await api.request("GET", "/who");
    expect(answer).toEqual({ status: 200, body: { through: "Ultron", actor: { type: "board", userId: "local-board", userName: "Local user", isInstanceAdmin: true, source: "local_implicit" } } });
    expect(actingThrough()).toBeNull();
    expect(await api.request("POST", "/echo", { title: "Fix the login page" })).toEqual({ status: 201, body: { title: "Fix the login page" } });
  });

  it("returns an error with the server's own words instead of throwing", async () => {
    const api = createOperatorApi(router(), {}, "Wisp");
    expect(await api.request("DELETE", "/things/t1")).toEqual({ status: 409, body: { error: "The thing is still in use by Ada." } });
    expect((await api.request("GET", "/broken")).status).toBe(500);
    expect(await api.request("GET", "/picture")).toEqual({ status: 406, body: { error: "The answer is not JSON, so it cannot be read here." } });
  });

  it("refuses its own routes and paths that are not plain, without calling the router", async () => {
    const api = createOperatorApi(router(), {}, "Wisp");
    for (const path of ["/commander/files", "/who/../commander/files", "//elsewhere/who", "/who%2F..%2Fcommander"]) {
      const answer = await api.request("GET", path);
      expect(answer.status, path).toBe(403);
      expect(JSON.stringify(answer.body)).not.toContain("secret");
    }
  });

  it("gives up on a request after its time limit", async () => {
    vi.useFakeTimers();
    const api = createOperatorApi(router(), {}, "Wisp");
    const pending = api.request("GET", "/forever");
    await vi.advanceTimersByTimeAsync(40_000);
    expect(await pending).toEqual({ status: 504, body: { error: "No answer within 40 seconds. It may still finish; look before trying again." } });
  });
});
