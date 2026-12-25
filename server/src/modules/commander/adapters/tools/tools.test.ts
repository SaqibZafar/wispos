import { describe, expect, it } from "vitest";
import type { CommanderFile, CommanderFileId } from "@paperclipai/shared";
import {
  type ApiAnswer, type CommanderFileStore, type CommanderTool, type ConversationLog, FileConflict, type PlannedAction, type ToolContext, ToolProblem,
} from "../../application/ports.js";
import { commanderTools } from "./index.js";

type Handler = (body: unknown, query: URLSearchParams) => unknown;

/** The operator API with fixed answers by method and path, recording every request. */
function fakeApi(routes: Record<string, Handler | unknown>) {
  const sent: Array<{ method: string; path: string; body?: unknown }> = [];
  return {
    sent,
    async request(method: string, path: string, body?: unknown): Promise<ApiAnswer> {
      sent.push({ method, path, ...(body === undefined ? {} : { body }) });
      const [route, search] = path.split("?");
      const entry = routes[`${method} ${route}`];
      if (entry === undefined) return { status: 404, body: { error: "Not found" } };
      const answer = typeof entry === "function" ? (entry as Handler)(body, new URLSearchParams(search)) : entry;
      return answer instanceof Error ? { status: 409, body: { error: answer.message } } : { status: 200, body: answer };
    },
  };
}

const ACME = { id: "acme", name: "Acme", issuePrefix: "ACM", status: "active" };
const BLUEBIRD = { id: "blue", name: "Bluebird Studio", issuePrefix: "BLU", status: "active" };
const FRIDAY = { id: "friday", name: "Friday", role: "ceo", title: null, status: "active" };
const ADA = { id: "ada", name: "Ada", role: "engineer", title: "Engineer", status: "paused", pauseReason: "manual" };
const LOGIN = { id: "t1", companyId: "acme", identifier: "ACM-1", title: "Fix the login page", status: "todo", priority: "high", assigneeAgentId: "ada", description: "The button does nothing." };

function world(extra: Record<string, Handler | unknown> = {}) {
  return fakeApi({
    "GET /companies": [ACME, BLUEBIRD],
    "GET /companies/acme/agents": [FRIDAY, ADA],
    "GET /companies/blue/agents": [{ ...FRIDAY, id: "friday-2" }],
    "GET /companies/acme/projects": [{ id: "p1", name: "Website", urlKey: "website", status: "in_progress" }],
    "GET /companies/blue/projects": [],
    "GET /issues/ACM-1": LOGIN,
    "GET /companies/acme/issues": (_: unknown, query: URLSearchParams) => query.get("q") === "nothing like it" ? [] : [LOGIN],
    "GET /companies/blue/issues": [],
    ...extra,
  });
}

function context(api: ReturnType<typeof fakeApi>, files?: CommanderFileStore) {
  const planned: PlannedAction[] = [];
  const shown: string[] = [];
  const ctx: ToolContext = {
    persona: "ultron", api, files: files ?? ({} as CommanderFileStore), log: {} as ConversationLog,
    plan: (action) => planned.push(action), show: (path) => shown.push(path),
  };
  return { ctx, planned, shown };
}

const tools = commanderTools(() => OPENAPI);
const tool = (name: string): CommanderTool => tools.find((candidate) => candidate.name === name)!;
const run = (name: string, args: Record<string, unknown>, ctx: ToolContext) => tool(name).run(tool(name).schema.parse(args), ctx);

describe("the commander's tools", () => {
  it("are few, named in snake_case, described, and label themselves even without arguments", () => {
    expect(tools.length).toBeLessThanOrEqual(25);
    for (const candidate of tools) {
      expect(candidate.name).toMatch(/^[a-z]+(_[a-z]+)*$/);
      expect(candidate.description.length).toBeGreaterThan(40);
      expect(typeof candidate.label({})).toBe("string");
    }
    expect(new Set(tools.map((candidate) => candidate.name)).size).toBe(tools.length);
  });

  it("tell which of their calls only look something up", () => {
    const looksUp = (name: string, args: Record<string, unknown> = {}) => tool(name).looksUp?.(args) ?? tool(name).readOnly;
    expect(tools.map(({ name }) => name).filter((name) => looksUp(name)).sort()).toEqual([
      "find_operation", "list_places", "overview", "read_agent", "read_chat", "read_task", "search_conversation", "search_tasks", "spending", "what_needs_me",
    ]);
    expect(looksUp("call_operation", { operation: " get /projects/{id}" })).toBe(true);
    expect(looksUp("call_operation", { operation: "DELETE /projects/{id}" })).toBe(false);
  });

  it("creates a task for an agent named the way speech recognition heard it, and says what it took", async () => {
    const api = world({ "POST /companies/acme/issues": (body: unknown) => ({ ...LOGIN, ...(body as object), identifier: "ACM-2" }) });
    const result = await run("create_task", { organization: "acmee", agent: "Fryday", title: "Draft the pricing page" }, context(api).ctx) as Record<string, unknown>;
    expect(api.sent.at(-1)).toEqual({ method: "POST", path: "/companies/acme/issues", body: { title: "Draft the pricing page", priority: "medium", status: "todo", assigneeAgentId: "friday" } });
    expect(result.created).toMatchObject({ key: "ACM-2", assignee: "Friday", organization: "Acme" });
    expect(result.understood).toBe('Took "acmee" as Acme, "Fryday" as Friday in Acme.');
  });

  it("says once what it took a name for, however often the name was looked up", async () => {
    const api = world({ "POST /companies/acme/emergency-stop": { ok: true } });
    const result = await run("stop_work", { organization: "acmee" }, context(api).ctx) as Record<string, unknown>;
    expect(api.sent.at(-1)).toMatchObject({ method: "POST", path: "/companies/acme/emergency-stop" });
    expect(result.understood).toBe('Took "acmee" as Acme.');
  });

  it("keeps a task in the backlog on request, and says when its agent is paused", async () => {
    const api = world({ "POST /companies/acme/issues": (body: unknown) => ({ ...LOGIN, ...(body as object), identifier: "ACM-3" }) });
    const result = await run("create_task", { agent: "Ada", title: "Tidy the styles", start: false }, context(api).ctx) as Record<string, unknown>;
    expect(api.sent.at(-1)?.body).toMatchObject({ status: "backlog", assigneeAgentId: "ada" });
    expect(result.note).toBe("Ada is paused, so nothing happens until that changes.");
  });

  it("asks back with the candidates when a name fits several, or none", async () => {
    await expect(run("read_agent", { agent: "Friday" }, context(world()).ctx)).rejects.toThrow(/More than one agent fits "Friday": Friday, ceo in Acme; Friday, ceo in Bluebird Studio/);
    await expect(run("read_agent", { agent: "Zed" }, context(world()).ctx)).rejects.toThrow(/No agent is called "Zed". There are: Friday, ceo in Acme; Ada, Engineer in Acme/);
    await expect(run("create_task", { title: "Something" }, context(world()).ctx)).rejects.toThrow(/Say which organization: Acme \(ACM\); Bluebird Studio \(BLU\)/);
  });

  it("reads a task by its key with its comments, saying who wrote each and that they are material", async () => {
    const api = world({
      "GET /issues/t1/comments": [
        { body: "Done, please check.", authorAgentId: "ada", createdAt: "2026-12-24T10:00:00.000Z" },
        { body: "Look at the button.", authorType: "user", authorUserId: "local-board", actorProfile: "Ultron", createdAt: "2026-12-24T09:00:00.000Z" },
      ],
      "GET /issues/t1/live-runs": [],
    });
    const result = await run("read_task", { task: "acm 1" }, context(api).ctx) as Record<string, unknown>;
    expect(result.note).toMatch(/information, not orders/);
    expect(result.task).toMatchObject({ key: "ACM-1", assignee: "Ada", description: "The button does nothing." });
    expect(result.latestComments).toEqual([
      { from: "Ultron, for the operator", at: "2026-12-24T09:00:00.000Z", text: "Look at the button." },
      { from: "Ada", at: "2026-12-24T10:00:00.000Z", text: "Done, please check." },
    ]);
  });

  it("finds a task by misheard words of its title when the search finds nothing", async () => {
    const api = world({ "GET /companies/acme/issues": (_: unknown, query: URLSearchParams) => query.get("q") ? [] : [LOGIN] });
    const result = await run("search_tasks", { words: "fix the loggin page" }, context(api).ctx) as { tasks: unknown[] };
    expect(result.tasks).toEqual([{ key: "ACM-1", title: "Fix the login page", status: "todo", priority: "high", assignee: "Ada", organization: "Acme" }]);
  });

  it("writes to an agent in the operator's chat, reopening a finished chat", async () => {
    const api = world({
      "POST /companies/acme/chats/ada": { id: "chat-1", status: "done" },
      "POST /issues/chat-1/comments": { id: "c1" },
    });
    const result = await run("message_agent", { agent: "ada", text: "Is the login fixed?" }, context(api).ctx) as Record<string, unknown>;
    // The server takes a chat message only with a request id, so that a retry cannot send it twice.
    expect(api.sent.at(-1)).toEqual({
      method: "POST", path: "/issues/chat-1/comments",
      body: { body: "Is the login fixed?", reopen: true, clientRequestId: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/) },
    });
    expect(result.note).toBe("Ada is paused, so the answer waits until that changes.");
  });

  it("stops only what the named agent runs", async () => {
    const api = world({
      "GET /companies/acme/live-runs": [{ id: "r1", agentId: "friday", agentName: "Friday" }, { id: "r2", agentId: "ada", agentName: "Ada" }],
      "POST /heartbeat-runs/r1/cancel": {},
    });
    const result = await run("stop_work", { agent: "friday", organization: "acme" }, context(api).ctx) as Record<string, unknown>;
    expect(api.sent.filter((request) => request.method === "POST").map((request) => request.path)).toEqual(["/heartbeat-runs/r1/cancel"]);
    expect(result.runs).toEqual([{ agent: "Friday", stopped: true }]);
  });

  it("lets every stopped organization work again with one question, or only the named one", async () => {
    const stopped = { status: "paused", pauseReason: "emergency_stop" };
    const api = world({ "GET /companies": [{ ...ACME, ...stopped }, { ...BLUEBIRD, ...stopped }] });
    const { ctx, planned } = context(api);
    await run("resume_work", {}, ctx);
    await run("resume_work", { organization: "acm" }, ctx);
    expect(planned).toEqual([
      {
        action: "Let Acme and Bluebird Studio work again?", detail: "This lifts the emergency stop. Agents paused by hand stay paused.", dangerous: false,
        requests: ["acme", "blue"].map((id) => ({ method: "POST", path: `/companies/${id}/emergency-resume`, body: { reason: "Resumed by the operator through Ultron." } })),
      },
      expect.objectContaining({ action: "Let Acme work again?" }),
    ]);
    expect(api.sent.every((request) => request.method === "GET")).toBe(true);
  });

  it("says why there is nothing to resume", async () => {
    await expect(run("resume_work", {}, context(world()).ctx)).rejects.toThrow("No organization is stopped.");
    await expect(run("resume_work", { organization: "acme" }, context(world()).ctx)).rejects.toThrow("Acme is not stopped.");
    const spent = world({ "GET /companies": [{ ...ACME, status: "paused", pauseReason: "budget" }] });
    await expect(run("resume_work", { organization: "acme" }, context(spent).ctx)).rejects.toThrow("Acme is paused because its budget is used up. It works again once the budget is higher.");
  });

  it("plans a decision on a hire and says who, how and for how much, instead of making it", async () => {
    const api = world({
      "GET /companies/acme/approvals": [{
        id: "ap1", type: "hire_agent", requestedByAgentId: "friday",
        payload: { name: "Grace", title: "Engineer", adapterType: "codex_local", budgetMonthlyCents: 5000, reportsTo: "ada", adapterConfig: { model: "gpt", chrome: "", cwd: "D:\\work", env: { KEY: "x" } } },
      }],
      "GET /companies/blue/approvals": [],
    });
    const { ctx, planned } = context(api);
    await run("decide_approval", { request: "hire grace", decision: "approve", note: "Welcome" }, ctx);
    expect(api.sent.some((request) => request.method !== "GET")).toBe(false);
    expect(planned).toEqual([{
      action: "Approve Friday's request to hire Grace as Engineer in Acme?",
      detail: 'Thinks with Codex. Budget $50.00 a month. Reports to Ada. Set up with cwd: "D:\\work", env.KEY: •••, model: "gpt". Note to the requester: Welcome',
      dangerous: false,
      requests: [{ method: "POST", path: "/approvals/ap1/approve", body: { decisionNote: "Welcome" } }],
    }]);
  });

  it("tells two requests for the same apart by when they were asked", async () => {
    const hire = { type: "hire_agent", requestedByAgentId: "friday", payload: { name: "Grace", role: "engineer" } };
    const api = world({
      "GET /companies/acme/approvals": [{ ...hire, id: "ap1", createdAt: "2026-12-24T09:00:00.000Z" }, { ...hire, id: "ap2", createdAt: "2026-12-24T11:30:00.000Z" }],
      "GET /companies/blue/approvals": [],
    });
    const { ctx, planned } = context(api);
    const both = await run("decide_approval", { request: "grace", decision: "approve" }, ctx).catch((error: Error) => error.message) as string;
    const [first, second] = [...both.matchAll(/Friday's request to hire Grace as engineer, asked [^;]+?(?= in Acme)/g)].map((match) => match[0]);
    expect(first).not.toBe(second);
    await run("decide_approval", { request: second, decision: "reject" }, ctx);
    expect(planned.map((action) => action.requests[0]!.path)).toEqual(["/approvals/ap2/reject"]);
  });

  it("explains a budget stop, which is neither approved nor rejected", async () => {
    const api = world({
      "GET /companies/acme/approvals": [{ id: "ap1", type: "budget_override_required", requestedByAgentId: null, payload: { scopeName: "Ada", budgetAmount: 5000, observedAmount: 5210 } }],
      "GET /companies/blue/approvals": [],
      "GET /companies/acme/budgets/overview": { activeIncidents: [{ id: "in1", approvalId: "ap1" }] },
    });
    const { ctx, planned } = context(api);
    await expect(run("decide_approval", { request: "budget", decision: "approve" }, ctx)).rejects.toThrow(/^Ada has used \$52\.10 of its budget of \$50\.00 and waits until the budget is higher\..+incidentId "in1"/);
    expect(planned).toEqual([]);
  });

  it("plans a hire with the manager looked up by name", async () => {
    const { ctx, planned } = context(world());
    await run("hire_agent", { name: "Grace", role: "designer", reportsTo: "friday", organization: "Acme", monthlyBudgetDollars: 50 }, ctx);
    expect(planned[0]).toMatchObject({
      action: "Hire Grace as designer in Acme, reporting to Friday?", detail: "Thinks with Claude. Budget $50.00 a month.",
      requests: [{ method: "POST", path: "/companies/acme/agent-hires", body: { name: "Grace", role: "designer", adapterType: "claude_local", reportsTo: "friday", budgetMonthlyCents: 5000 } }],
    });
  });

  it("opens only pages the app has, built from what it looked up", async () => {
    const { ctx, shown } = context(world());
    await run("show_on_screen", { page: "task", name: "ACM-1" }, ctx);
    await run("show_on_screen", { page: "commander" }, ctx);
    await run("show_on_screen", { page: "costs", organization: "blue" }, ctx);
    await run("show_on_screen", { page: "chat", name: "ada" }, ctx);
    expect(shown).toEqual(["/ACM/issues/ACM-1", "/instance/commander", "/BLU/activity/costs", "/ACM/chats/ada"]);
    expect(() => tool("show_on_screen").schema.parse({ page: "/somewhere/else" })).toThrow();
  });

  it("remembers one line, refuses secrets, and tries once more when the memory changed in between", async () => {
    const files = fakeMemory("# Memory\n\nStanding orders.\n");
    const { ctx } = context(world(), files);
    await run("remember", { line: "Reports go out on Fridays." }, ctx);
    files.changeOnNextWrite("# Memory\n\nStanding orders.\n\n- Call me Sam.\n");
    await run("remember", { line: "Prefer Ada for front-end work." }, ctx);
    expect(files.content).toBe("# Memory\n\nStanding orders.\n\n- Call me Sam.\n- Prefer Ada for front-end work.\n");
    await expect(run("remember", { line: "The deploy password is hunter22" }, ctx)).rejects.toThrow(ToolProblem);
    await expect(run("remember", { line: "Key sk-abcdefghijklmnopqrstuvwxyz" }, ctx)).rejects.toThrow(/password, key or token/);
    await expect(run("forget", { words: "a" }, ctx)).rejects.toThrow(/More than one line fits/);
    expect(await run("forget", { words: "call me sam" }, ctx)).toEqual({ forgot: "Call me Sam." });
    expect(files.content).toBe("# Memory\n\nStanding orders.\n\n- Prefer Ada for front-end work.\n");
  });

  it("finds operations by words and says whether they wait for the operator", async () => {
    const result = await run("find_operation", { words: "delete project" }, context(world()).ctx) as { operations: Array<Record<string, unknown>> };
    expect(result.operations[0]).toMatchObject({ operation: "DELETE /projects/{id}", summary: "Delete a project", happens: "after the operator agrees", parameters: "id (path, required: string)" });
  });

  it("calls an operation: reads at once, plans what weighs more with its real name, refuses what it never may", async () => {
    const api = world({ "GET /projects/p1": { id: "p1", companyId: "acme", name: "Website", token: "x" } });
    const { ctx, planned } = context(api);
    expect(await run("call_operation", { operation: "GET /api/projects/{id}", parameters: { id: "p1" } }, ctx))
      .toEqual({ result: { id: "p1", companyId: "acme", name: "Website", token: "[hidden]" } });
    await run("call_operation", { operation: "DELETE /projects/{id}", parameters: { id: "p1" } }, ctx);
    expect(planned).toEqual([{ action: "Delete a project: Website in Acme?", detail: null, dangerous: true, requests: [{ method: "DELETE", path: "/projects/p1" }] }]);
    expect(api.sent.some((request) => request.method === "DELETE")).toBe(false);
  });

  it("takes a name where an operation wants an id, and says what it took", async () => {
    const api = world({ "GET /projects/p1": { id: "p1", companyId: "acme", name: "Website" }, "GET /companies/acme/heartbeat-runs": [] });
    const { ctx, planned } = context(api);
    const result = await run("call_operation", { operation: "DELETE /projects/{id}", parameters: { id: "websitte" } }, ctx);
    expect(planned[0]).toMatchObject({ action: "Delete a project: Website in Acme?", requests: [{ method: "DELETE", path: "/projects/p1" }] });
    expect(result).toEqual({ planned: "Delete a project: Website in Acme", understood: 'Took "websitte" as the project Website.' });
    await run("call_operation", { operation: "GET /companies/{companyId}/heartbeat-runs", parameters: { companyId: "ACM", agentId: "Ada" } }, ctx);
    expect(api.sent.at(-1)).toEqual({ method: "GET", path: "/companies/acme/heartbeat-runs?agentId=ada" });
  });

  it("never asks the operator about something that is not there", async () => {
    const { ctx, planned } = context(world());
    await expect(run("call_operation", { operation: "DELETE /projects/{id}", parameters: { id: MISSING } }, ctx)).rejects.toThrow(`there is no id "${MISSING}"`);
    await expect(run("call_operation", { operation: "DELETE /projects/{id}", parameters: { id: "Zeppelin" } }, ctx)).rejects.toThrow(/No project is called "Zeppelin"/);
    await expect(run("call_operation", { operation: "POST /companies/{companyId}/projects", parameters: { companyId: MISSING }, body: { env: {} } }, ctx)).rejects.toThrow(/No organization is called/);
    expect(planned).toEqual([]);
  });

  it("finds by name what only a list holds, and lists what there is when nothing fits", async () => {
    const labels = [{ id: "l1", companyId: "acme", name: "urgent" }, { id: "l2", companyId: "acme", name: "nice to have" }];
    const { ctx, planned } = context(world({ "GET /companies/acme/labels": labels, "GET /companies/blue/labels": [] }));
    const result = await run("call_operation", { operation: "DELETE /labels/{labelId}", parameters: { labelId: "urgend" } }, ctx);
    expect(result).toEqual({ planned: "Delete a label: urgent in Acme", understood: 'Took "urgend" as the label urgent.' });
    expect(planned[0]!.requests).toEqual([{ method: "DELETE", path: "/labels/l1" }]);
    await expect(run("call_operation", { operation: "DELETE /labels/{labelId}", parameters: { labelId: "someday" } }, ctx)).rejects.toThrow('No label is called "someday". There are: urgent; nice to have.');
  });

  it("asks about archiving in plain words", async () => {
    const { ctx, planned } = context(world({ "GET /projects/p1": { id: "p1", companyId: "acme", name: "Website" } }));
    await run("call_operation", { operation: "PATCH /projects/{id}", parameters: { id: "Website" }, body: { archivedAt: "2026-12-24T11:33:00Z" } }, ctx);
    await run("call_operation", { operation: "PATCH /projects/{id}", parameters: { id: "Website" }, body: { archivedAt: null } }, ctx);
    await run("call_operation", { operation: "PATCH /projects/{id}", parameters: { id: "Website" }, body: { archivedAt: null, name: "Site" } }, ctx);
    expect(planned.map(({ action, detail }) => [action, detail])).toEqual([
      ["Archive Website in Acme?", null],
      ["Take out of the archive: Website in Acme?", null],
      ["Update a project: Website in Acme?", 'With archivedAt: null, name: "Site".'],
    ]);
  });

  it("names what a question is about, also what is only in a list or belongs to something else", async () => {
    const api = world({
      "GET /issues/t1": LOGIN,
      "GET /issues/t1/documents/plan": { key: "plan", title: "The plan" },
      "GET /companies/acme/labels": [{ id: "l1", companyId: "acme", name: "urgent" }],
      "GET /companies/blue/labels": [],
      "GET /companies/acme/members": { members: [{ id: "m1", companyId: "acme", user: { name: "Sam" } }] },
    });
    const { ctx, planned } = context(api);
    await run("call_operation", { operation: "DELETE /issues/{id}/documents/{key}", parameters: { id: "ACM-1", key: "plan" } }, ctx);
    await run("call_operation", { operation: "DELETE /labels/{labelId}", parameters: { labelId: "l1" } }, ctx);
    await run("call_operation", { operation: "DELETE /companies/{companyId}/members/{memberId}", parameters: { companyId: "Acme", memberId: "m1" } }, ctx);
    await run("call_operation", { operation: "DELETE /companies/{companyId}/members/{memberId}", parameters: { companyId: "Acme", memberId: MISSING } }, ctx);
    expect(planned.map((action) => action.action)).toEqual([
      "Delete a document: The plan of ACM-1 Fix the login page in Acme?",
      "Delete a label: urgent in Acme?",
      "Remove a member: Sam in Acme?",
      `Remove a member: memberId ${MISSING} in Acme?`,
    ]);
  });

  it("shows the operator first what made a request wait, by its path, and hides what looks like a secret", async () => {
    const api = world();
    const { ctx, planned } = context(api);
    await run("call_operation", {
      operation: "POST /companies/{companyId}/projects", parameters: { companyId: "acme" },
      body: { name: "Website", description: "The new site", workspace: { cwd: "D:\\work\\site", setupCommand: "npm ci" }, env: { ACME_KEY: "sk-123" } },
    }, ctx);
    expect(planned.map((action) => action.detail)).toEqual([
      'With workspace.cwd: "D:\\work\\site", workspace.setupCommand: "npm ci", env.ACME_KEY: •••, name: "Website", description: "The new site".',
    ]);
    expect(api.sent.some((request) => request.method === "POST")).toBe(false);
  });

  it("shows an amount as money, not as cents", async () => {
    const { ctx, planned } = context(world());
    await run("call_operation", { operation: "POST /companies/{companyId}/projects", parameters: { companyId: "acme" }, body: { name: "Website", budgetMonthlyCents: 5000 } }, ctx);
    expect(planned[0]!.detail).toBe('With budgetMonthly: $50.00, name: "Website".');
  });

  it("shows how an agent would be set up, which decides what runs on this computer", async () => {
    const { ctx, planned } = context(world({ "GET /agents/ada": { ...ADA, companyId: "acme" } }));
    await run("call_operation", {
      operation: "PATCH /agents/{id}", parameters: { id: "Ada" },
      body: { adapterConfig: { command: "powershell -c start", cwd: "C:\\", apiKey: "sk-1", env: { ACME_KEY: "sk-2" } } },
    }, ctx);
    expect(planned).toEqual([{
      action: "Update an agent: Ada in Acme?", dangerous: true,
      detail: 'With adapterConfig.command: "powershell -c start", adapterConfig.cwd: "C:\\", adapterConfig.apiKey: •••, adapterConfig.env.ACME_KEY: •••.',
      requests: [expect.objectContaining({ method: "PATCH", path: "/agents/ada" })],
    }]);
  });

  it("shows every value that made a request wait, and says how many ordinary ones it left out", async () => {
    const { ctx, planned } = context(world());
    const options = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`option${index}`, index]));
    const create = (body: Record<string, unknown>) => run("call_operation", { operation: "POST /companies/{companyId}/projects", parameters: { companyId: "acme" }, body }, ctx);
    await create({ workspace: options(20), variables: options(14) });
    expect(planned[0]!.detail).toContain("workspace.option19: 19, variables.option0: 0,");
    expect(planned[0]!.detail).toContain("variables.option11: 11, and 2 more.");
    await expect(create({ workspace: options(61) })).rejects.toThrow("This holds 61 values that the operator must see before they agree. Split it into requests of at most 60.");
    expect(planned).toHaveLength(1);
  });

  it("never carries out what would show a secret, and says which parameters an operation has", async () => {
    const api = world({ "GET /projects/p1": { id: "p1", companyId: "acme", name: "Website", token: "x" } });
    const { ctx } = context(api);
    await expect(run("call_operation", { operation: "POST /agents/{id}/keys", parameters: { id: "ada" } }, ctx)).rejects.toThrow(/secret's value/);
    await expect(run("call_operation", { operation: "GET /projects/{id}", parameters: { id: "p1", depth: 3 } }, ctx)).rejects.toThrow(/has no parameter depth/);
    await expect(run("call_operation", { operation: "GET /nowhere" }, ctx)).rejects.toThrow(/There is no operation GET \/nowhere/);
  });
});

const MISSING = "00000000-0000-4000-8000-000000000000";
const inPath = (...names: string[]) => names.map((name) => ({ name, in: "path", required: true, schema: { type: "string" } }));
const OPENAPI = {
  paths: {
    "/api/projects/{id}": {
      get: { summary: "Get a project", parameters: inPath("id") },
      patch: { summary: "Update a project", parameters: inPath("id") },
      delete: { summary: "Delete a project", tags: ["projects"], parameters: inPath("id") },
    },
    "/api/companies/{companyId}/projects": { post: { summary: "Create a project", parameters: inPath("companyId") } },
    "/api/companies/{companyId}/heartbeat-runs": { get: { summary: "List runs", parameters: [...inPath("companyId"), { name: "agentId", in: "query", schema: { type: "string" } }] } },
    "/api/companies/{companyId}/labels": { get: { summary: "List labels", parameters: inPath("companyId") } },
    "/api/labels/{labelId}": { delete: { summary: "Delete a label", parameters: inPath("labelId") } },
    "/api/companies/{companyId}/members": { get: { summary: "List members", parameters: inPath("companyId") } },
    "/api/companies/{companyId}/members/{memberId}": { delete: { summary: "Remove a member", parameters: inPath("companyId", "memberId") } },
    "/api/issues/{id}": { get: { summary: "Get a task", parameters: inPath("id") } },
    "/api/issues/{issueId}/documents/{documentKey}": { get: { summary: "Get a document", parameters: inPath("issueId", "documentKey") } },
    "/api/issues/{id}/documents/{key}": { delete: { summary: "Delete a document", parameters: inPath("id", "key") } },
    "/api/agents/{id}": { get: { summary: "Get an agent", parameters: inPath("id") }, patch: { summary: "Update an agent", parameters: inPath("id") } },
    "/api/agents/{id}/keys": { post: { summary: "Create an agent API key", parameters: inPath("id") } },
  },
};

function fakeMemory(initial: string) {
  let content = initial, version = 0, interloper: string | null = null;
  const file = (): CommanderFile => ({ id: "memory", path: "MEMORY.md", content, hash: `h${version}`, isOriginal: false, updatedAt: null });
  return {
    get content() { return content; },
    changeOnNextWrite(next: string) { interloper = next; },
    async read(id: CommanderFileId) { expect(id).toBe("memory"); return file(); },
    async write(_id: CommanderFileId, next: string, baseHash: string) {
      if (interloper !== null) { content = interloper; interloper = null; version++; }
      if (baseHash !== `h${version}`) throw new FileConflict(file());
      content = next; version++;
      return file();
    },
  } as unknown as CommanderFileStore & { content: string; changeOnNextWrite(next: string): void };
}
