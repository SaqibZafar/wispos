import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { CommanderTool } from "../application/ports.js";
import { commanderMcpRoutes, type CommanderToolHost } from "./mcp-endpoint.js";

const tool: CommanderTool = {
  name: "overview", description: "The state of every organization.", schema: z.object({ organization: z.string().optional() }), readOnly: true,
  label: () => "Reading", run: async () => null,
};

function app(token: string | null = "the-secret") {
  const host: CommanderToolHost = {
    currentToken: () => token,
    tools: () => [tool],
    callTool: vi.fn(async (name: string) => ({ text: `{"called":"${name}"}`, isError: false })),
  };
  const server = express();
  server.use(express.json());
  server.use(commanderMcpRoutes(host));
  return { server, host };
}

const rpc = (method: string, params: Record<string, unknown> = {}) => ({ jsonrpc: "2.0", id: 1, method, params });
const post = (server: express.Express, body: unknown) => request(server).post("/mcp/commander")
  .set("Accept", "application/json, text/event-stream").set("Content-Type", "application/json").send(body as object);

describe("the commander's tool endpoint", () => {
  it("lists the tools and calls one for the engine with the session's secret", async () => {
    const { server, host } = app();
    const listed = await post(server, rpc("tools/list")).set("Authorization", "Bearer the-secret");
    expect(listed.status).toBe(200);
    expect(listed.body.result.tools).toEqual([{
      name: "overview", description: "The state of every organization.", annotations: { readOnlyHint: true },
      inputSchema: expect.objectContaining({ type: "object", properties: { organization: { type: "string" } } }),
    }]);
    const called = await post(server, rpc("tools/call", { name: "overview", arguments: { organization: "Acme" } })).set("Authorization", "Bearer the-secret");
    expect(called.body.result).toEqual({ isError: false, content: [{ type: "text", text: '{"called":"overview"}' }] });
    expect(host.callTool).toHaveBeenCalledWith("overview", { organization: "Acme" });
  });

  it("answers anything without the secret of the open session with a bare 401", async () => {
    for (const [token, header] of [["the-secret", undefined], ["the-secret", "Bearer wrong"], [null, "Bearer the-secret"]] as const) {
      const { server, host } = app(token);
      const attempt = post(server, rpc("tools/list"));
      const response = await (header ? attempt.set("Authorization", header) : attempt);
      expect(response.status).toBe(401);
      expect(response.text).toBe("");
      expect(host.callTool).not.toHaveBeenCalled();
    }
  });

  it("does not exist for a browser or for another host name", async () => {
    const { server } = app();
    const fromPage = await post(server, rpc("tools/list")).set("Authorization", "Bearer the-secret").set("Origin", "http://127.0.0.1:3100");
    expect([fromPage.status, fromPage.text]).toEqual([404, ""]);
    const renamed = await post(server, rpc("tools/list")).set("Authorization", "Bearer the-secret").set("Host", "attacker.example:4300");
    expect([renamed.status, renamed.text]).toEqual([404, ""]);
  });

  it("takes only POST", async () => {
    const { server } = app();
    const response = await request(server).get("/mcp/commander").set("Authorization", "Bearer the-secret");
    expect(response.status).toBe(405);
  });
});
