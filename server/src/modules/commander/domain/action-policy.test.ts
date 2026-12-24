import { describe, expect, it } from "vitest";
import { buildOpenApiDocument } from "../../../routes/openapi.js";
import { classifyAction, needsClearWord, ORDINARY_OPERATIONS, refusal, UNDOCUMENTED_ORDINARY_OPERATIONS } from "./action-policy.js";

const METHODS = ["get", "post", "put", "patch", "delete"];
const operations = Object.entries(buildOpenApiDocument().paths as Record<string, Record<string, unknown>>)
  .filter(([path]) => path.startsWith("/api/"))
  .flatMap(([path, entry]) => Object.keys(entry).filter((method) => METHODS.includes(method))
    .map((method) => ({ method: method.toUpperCase(), template: path.slice(4), sample: path.slice(4).replace(/\{[^}]+\}/g, "x1") })));

describe("the commander's action policy", () => {
  it("puts every operation of the API in a class, and no DELETE happens at once", () => {
    expect(operations.length).toBeGreaterThan(500);
    for (const { method, sample } of operations) {
      const verdict = classifyAction(method, sample);
      expect(["now", "ask", "never"]).toContain(verdict.class);
      if (method === "DELETE") expect(verdict.class, `DELETE ${sample}`).not.toBe("now");
    }
  });

  it("does at once exactly the listed ordinary work, each of which still exists in the API", () => {
    const documented = new Set(operations.map(({ method, template }) => `${method} ${template}`));
    for (const entry of ORDINARY_OPERATIONS) {
      if (!UNDOCUMENTED_ORDINARY_OPERATIONS.has(entry)) expect(documented, entry).toContain(entry);
    }
    const immediate = operations.filter(({ method, sample }) => method !== "GET" && classifyAction(method, sample).class === "now")
      .map(({ method, template }) => `${method} ${template}`);
    expect(immediate.sort()).toEqual(ORDINARY_OPERATIONS.filter((entry) => !UNDOCUMENTED_ORDINARY_OPERATIONS.has(entry)).sort());
  });

  it("needs a clear word for everything but reading and stopping work", () => {
    const free = operations.filter(({ method, sample }) => method !== "GET" && !needsClearWord(method, sample)).map(({ method, template }) => `${method} ${template}`);
    expect(free.sort()).toEqual(["POST /companies/{companyId}/emergency-stop", "POST /heartbeat-runs/{runId}/cancel"]);
    expect(needsClearWord("GET", "/companies/c1/issues?q=login")).toBe(false);
  });

  it("reads at once, but never what would reveal a secret's value", () => {
    expect(classifyAction("GET", "/companies/c1/issues?q=login").class).toBe("now");
    expect(classifyAction("GET", "/secrets/s1/usage").class).toBe("now");
    expect(classifyAction("POST", "/tool-gateway/gateway-tokens/t1/reveal").class).toBe("never");
    expect(classifyAction("POST", "/agents/a1/keys").class).toBe("never");
    expect(classifyAction("GET", "/agent-setup-progress/p1/oauth-client").class).toBe("never");
  });

  it("asks before deleting, dismissing, hiring, deciding, budgets, secrets, settings and anything unknown", () => {
    for (const [method, path] of [
      ["DELETE", "/projects/p1"], ["POST", "/agents/a1/terminate"], ["POST", "/companies/c1/agent-hires"],
      ["POST", "/approvals/a1/approve"], ["POST", "/approvals/a1/reject"], ["PATCH", "/companies/c1/budgets"],
      ["POST", "/companies/c1/secrets"], ["PATCH", "/instance/settings/general"], ["POST", "/companies/c1/emergency-resume"],
      ["POST", "/companies/c1/archive"], ["POST", "/routines/r1/revisions/v1/restore"], ["POST", "/something/new"],
    ]) expect(classifyAction(method!, path!).class, `${method} ${path}`).toBe("ask");
  });

  it("asks when an ordinary change archives, hides, opens access or sets the environment", () => {
    expect(classifyAction("PATCH", "/projects/p1", { name: "Site" }).class).toBe("now");
    expect(classifyAction("PATCH", "/projects/p1", { archivedAt: "2026-12-24T10:00:00.000Z" }).class).toBe("ask");
    expect(classifyAction("PATCH", "/projects/p1", { status: "archived" }).class).toBe("ask");
    expect(classifyAction("PATCH", "/issues/i1", { status: "done" }).class).toBe("now");
    expect(classifyAction("PATCH", "/issues/i1", { hiddenAt: "2026-12-24T10:00:00.000Z" }).class).toBe("ask");
    expect(classifyAction("PATCH", "/routines/r1", { env: { TOKEN: "x" } }).class).toBe("ask");
    expect(classifyAction("POST", "/issues/i1/comments", { body: "hi", onBehalfOfUserId: "u2" }).class).toBe("ask");
  });

  it("asks when an ordinary request brings along a folder, a command or anything else it does not know, however deep", () => {
    const project = (workspace: unknown) => classifyAction("POST", "/companies/c1/projects", { name: "Website", description: "The new site", workspace }).class;
    expect(project(undefined)).toBe("now");
    expect(project({ sourceType: "local_path", cwd: "D:/work/site" })).toBe("ask");
    expect(project({ sourceType: "git_repo", repoUrl: "https://example.com/x.git", setupCommand: "npm ci" })).toBe("ask");

    const batch = (task: Record<string, unknown>) => classifyAction("POST", "/companies/c1/issues/batch", { projectId: "p1", tasks: [{ key: "a", title: "One" }, { key: "b", title: "Two", ...task }] }).class;
    expect(batch({ priority: "high", needs: ["a"], labels: { area: "web" } })).toBe("now");
    expect(batch({ status: "archived" })).toBe("ask");
    expect(batch({ blocks: [{ schema: "x", data: {} }] })).toBe("ask");
    expect(classifyAction("POST", "/companies/c1/issues/batch", { tasks: "all of them" }).class).toBe("ask");

    expect(classifyAction("POST", "/issues/i1/assign", { assigneeAgentId: "a1", force: true }).class).toBe("ask");
    expect(classifyAction("PATCH", "/issues/i1", { somethingNew: true }).class).toBe("ask");
    expect(classifyAction("PATCH", "/issues/i1", ["status"]).class).toBe("ask");
  });

  it("does the everyday changes at once with all they usually say", () => {
    for (const [method, path, body] of [
      ["POST", "/companies/c1/issues", { title: "Fix the login page", description: "It is broken", status: "todo", priority: "high", projectId: "p1", assigneeAgentId: "a1", labelIds: ["l1"], blockedByIssueIds: ["i2"] }],
      ["PATCH", "/issues/i1", { status: "in_progress", assigneeAgentId: null, comment: "Go on", reopen: true }],
      ["POST", "/issues/i1/comments", { body: "Look at the button first.", clientRequestId: "r1" }],
      ["PUT", "/issues/i1/documents/plan", { title: "Plan", format: "markdown", body: "# Plan", baseRevisionId: null }],
      ["POST", "/companies/c1/goals", { title: "Launch", level: "company", status: "active", ownerAgentId: "a1" }],
      ["PATCH", "/routines/r1", { title: "Weekly report", schedule: { cronExpression: "0 9 * * 1", timezone: "Asia/Karachi" }, status: "paused" }],
      ["POST", "/routines/r1/run", { variables: { week: "52" } }],
      ["POST", "/agents/a1/wakeup", { reason: "The operator asked", payload: { taskId: "i1" } }],
      ["POST", "/agents/a1/pause", undefined],
      ["POST", "/companies/c1/emergency-stop", { reason: "The operator said stop" }],
    ] as const) expect(classifyAction(method, path, body).class, `${method} ${path}`).toBe("now");
  });

  it("refuses its own routes, sign-in, the operator's credentials, endless streams, binary data and paths that are not plain", () => {
    for (const [method, path] of [
      ["POST", "/commander/confirmations/decide"], ["PUT", "/commander/files/soul-ultron"], ["GET", "/auth/get-session"],
      ["POST", "/cli-auth/challenges"], ["POST", "/companies/c1/adapters/claude_local/host-login/sign-in"],
      ["POST", "/board-api-keys"], ["GET", "/companies/c1/me/user-secrets"], ["GET", "/companies/c1/events/stream"],
      ["GET", "/attachments/a1/content"], ["POST", "/companies/import"], ["GET", "/companies/c1/audit/agent-actions.csv"],
      ["GET", "/issues/../commander"], ["GET", "//evil.example/api"], ["GET", "http://evil.example/api"],
      ["GET", "/issues/%2e%2e/x"], ["GET", "/issues%2Fx"], ["GET", "issues"], ["GET", "/issues\\x"], ["HEAD", "/issues/i1"],
    ]) {
      expect(refusal(method!, path!), `${method} ${path}`).not.toBeNull();
      expect(classifyAction(method!, path!).class).toBe("never");
    }
    expect(refusal("GET", "/issues/ACM-12/comments?limit=5&order=desc")).toBeNull();
  });
});
