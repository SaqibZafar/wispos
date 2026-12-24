import { describe, expect, it } from "vitest";
import type { ApiAnswer, OperatorApi } from "../application/ports.js";
import { createSituation } from "./situation.js";

function fakeApi(routes: Record<string, unknown>): OperatorApi & { count: number } {
  const api = {
    count: 0,
    async request(method: string, path: string): Promise<ApiAnswer> {
      api.count++;
      const body = routes[`${method} ${path.split("?")[0]}`];
      return body === undefined ? { status: 500, body: { error: "broken" } } : { status: 200, body };
    },
  };
  return api;
}

const org = (id: string, name: string, prefix: string) => ({ id, name, issuePrefix: prefix, status: "active" });
const quiet = (id: string) => ({
  [`GET /companies/${id}/dashboard`]: { tasks: { open: 2, inProgress: 0, blocked: 0 }, costs: { monthSpendCents: 0, monthBudgetCents: 0 } },
  [`GET /companies/${id}/agents`]: [{ id: `${id}-a`, name: "Ada", status: "idle" }],
  [`GET /companies/${id}/live-runs`]: [],
  [`GET /companies/${id}/attention`]: { totalCount: 0, items: [] },
});

const ACME = {
  "GET /companies/acme/dashboard": { tasks: { open: 4, inProgress: 1, blocked: 1 }, costs: { monthSpendCents: 1234, monthBudgetCents: 5000 } },
  "GET /companies/acme/agents": [
    { id: "friday", name: "Friday", status: "running" }, { id: "ada", name: "Ada", status: "paused" }, { id: "old", name: "Old", status: "terminated" },
  ],
  "GET /companies/acme/live-runs": [{ agentId: "friday", agentName: "Friday", issueId: "t1" }],
  "GET /companies/acme/issues": [{ id: "t1", identifier: "ACM-1", title: "Fix the login page" }],
  "GET /companies/acme/attention": { totalCount: 2, items: [{ subject: { title: "Hire Grace" } }, { subject: { title: "Approve the plan" } }] },
  "GET /issues/ACM-1": { identifier: "ACM-1", title: "Fix the login page", status: "in_progress" },
};

describe("the situation", () => {
  it("describes each organization compactly, the same way for the same state, and what is on screen", async () => {
    const api = fakeApi({ "GET /companies": [org("acme", "Acme", "ACM"), org("blue", "Bluebird Studio", "BLU")], ...ACME, ...quiet("blue") });
    const situation = createSituation();
    const text = await situation.describe(api, { companyId: "acme", path: "/ACM/issues/ACM-1" });
    expect(text).toBe([
      "Organizations:",
      "- Acme (ACM): agents 1 running, 1 paused; tasks: 4 open, 1 in progress, 1 blocked; spent this month $12.34 of $50.00.",
      "  - Friday works on ACM-1 Fix the login page",
      "  - 2 waiting for you, the most urgent: Hire Grace; Approve the plan",
      "- Bluebird Studio (BLU): agents 1 idle; tasks: 2 open, 0 in progress, 0 blocked; spent this month $0.00.",
      "On screen: Acme, the task ACM-1 \"Fix the login page\" (in progress).",
    ].join("\n"));
    expect(await situation.describe(api, { companyId: "acme", path: "/ACM/issues/ACM-1" })).toBe(text);
  });

  it("still describes the others when one organization cannot be read", async () => {
    const api = fakeApi({ "GET /companies": [org("acme", "Acme", "ACM"), org("blue", "Bluebird Studio", "BLU")], ...ACME });
    const text = await createSituation().describe(api, { companyId: null, path: null });
    expect(text).toContain("- Acme (ACM): agents 1 running");
    expect(text).toContain("- Bluebird Studio (BLU): its state could not be read just now.");
  });

  it("keeps the quiet ones to a line each when there are many organizations", async () => {
    const many = Array.from({ length: 12 }, (_, index) => org(`o${index}`, `Org ${String(index).padStart(2, "0")}`, `O${index}`));
    const routes = Object.assign({ "GET /companies": [org("acme", "Acme", "ACM"), ...many] }, ACME, ...many.map((entry) => quiet(entry.id)));
    const text = await createSituation().describe(fakeApi(routes), { companyId: null, path: null });
    expect(text).toContain("  - Friday works on ACM-1 Fix the login page");
    expect(text).toContain("- Org 00 (O0): 1 agent, tasks: 2 open, 0 in progress, 0 blocked, nothing running, nothing waits for you.");
    expect(text.length).toBeLessThan(6_000);
  });
});
