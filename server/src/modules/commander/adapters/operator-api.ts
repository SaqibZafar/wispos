import express, { type Request, type Router } from "express";
import { createApiInjector } from "../../../services/public-mcp/capabilities.js";
import { runActingThrough } from "../../../services/acting-through.js";
import type { ApiAnswer, ApiMethod, OperatorApi } from "../application/ports.js";
import { refusal } from "../domain/action-policy.js";

/** The person at this computer, as `actorMiddleware` makes them in local_trusted mode. */
const OPERATOR: Request["actor"] = {
  type: "board", userId: "local-board", userName: "Local user", isInstanceAdmin: true, source: "local_implicit",
};
const TIMEOUT_MS = 40_000;

/**
 * `name`: who the operator acts through, "Wisp" or "Ultron". Unlike the public
 * MCP dispatch, an error keeps the server's own words, because the commander
 * has to tell the operator what went wrong.
 */
export function createOperatorApi(api: Router, parentLocals: Record<string, unknown>, name: string): OperatorApi {
  // The request reaches the router on events of its own, outside this call's async context, so the name is set again there.
  const named = express.Router();
  named.use((_req, _res, next) => runActingThrough(name, next));
  named.use(api);
  const send = createApiInjector(named, parentLocals);
  return {
    async request(method: ApiMethod, path: string, body?: unknown): Promise<ApiAnswer> {
      const refused = refusal(method, path);
      if (refused) return { status: 403, body: { error: refused } };
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<ApiAnswer>((resolve) => {
        timer = setTimeout(() => resolve({ status: 504, body: { error: `No answer within ${TIMEOUT_MS / 1000} seconds. It may still finish; look before trying again.` } }), TIMEOUT_MS);
      });
      const answer = send(OPERATOR, method, path, body).then((response): ApiAnswer => {
        if (response.statusCode === 204 || !response.payload) return { status: response.statusCode, body: null };
        if (!/[/+]json\b/.test(String(response.headers["content-type"] ?? ""))) {
          return { status: 406, body: { error: "The answer is not JSON, so it cannot be read here." } };
        }
        try {
          return { status: response.statusCode, body: response.json() };
        } catch {
          return { status: 502, body: { error: "The answer could not be read." } };
        }
      });
      try {
        return await Promise.race([answer, late]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
