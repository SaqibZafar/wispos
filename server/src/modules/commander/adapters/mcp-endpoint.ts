import { timingSafeEqual } from "node:crypto";
import { Router, type Request } from "express";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { CommanderTool } from "../application/ports.js";

export const COMMANDER_MCP_PATH = "/mcp/commander";

/** What the endpoint needs of the commander. */
export interface CommanderToolHost {
  currentToken(): string | null;
  tools(): readonly CommanderTool[];
  callTool(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }>;
}

const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** The engine on this computer, never a browser: a browser sends an Origin, and a page that renamed itself to this address shows in Host. */
function fromThisComputer(req: Request): boolean {
  const host = (req.headers.host ?? "").toLowerCase().replace(/:\d+$/, "");
  return LOOPBACK_ADDRESSES.has(req.socket.remoteAddress ?? "") && LOOPBACK_HOSTS.has(host) && req.headers.origin === undefined;
}

function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The commander's tools over MCP, for the one engine process the server keeps.
 * Mounted before the actor middleware, so that its secret is never taken for a
 * board or agent key. Every refusal is bare and explains nothing.
 */
export function commanderMcpRoutes(host: CommanderToolHost): Router {
  const router = Router();
  router.all(COMMANDER_MCP_PATH, async (req, res) => {
    if (!fromThisComputer(req)) {
      res.status(404).end();
      return;
    }
    const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? "")?.[1];
    const expected = host.currentToken();
    if (!token || !expected || !sameSecret(token, expected)) {
      res.status(401).end();
      return;
    }
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      res.status(405).end();
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    const server = new Server({ name: "wispos", version: "1.0.0" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: host.tools().map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: z.toJSONSchema(tool.schema) as { type: "object"; properties: Record<string, unknown> },
        annotations: { readOnlyHint: tool.readOnly },
      })),
    }));
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const result = await host.callTool(request.params.name, request.params.arguments ?? {});
      return { isError: result.isError, content: [{ type: "text", text: result.text }] };
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  return router;
}
