import { randomUUID } from "node:crypto";
import { z } from "zod";
import { AGENT_ROLES, COMMANDER_PERSONA_NAMES, ISSUE_PRIORITIES, ISSUE_STATUSES } from "@paperclipai/shared";
import { type CommanderTool, type OperatorApi, ToolProblem } from "../../application/ports.js";
import { askedAt, describeRequest } from "./approvals.js";
import { call, cut, directory, money, record, rows, segment, taskSummary, text } from "./directory.js";
import { pickOne } from "./match.js";

const organization = z.string().max(200).optional()
  .describe("The organization by name, prefix or part of its name. Needed only when the names alone do not settle it.");
const said = (value: unknown) => text(value) ?? "";
/** States in which an agent starts nothing, in words. */
const IDLE: Record<string, string> = { paused: "paused", pending_approval: "waiting for approval", terminated: "dismissed", error: "in error" };

/** Cancels runs, one by one, and says which. */
async function cancelRuns(api: OperatorApi, runs: Array<Record<string, unknown>>) {
  const outcomes = await Promise.all(runs.map(async (run) => {
    const answer = await api.request("POST", `/heartbeat-runs/${segment(run.id)}/cancel`, {});
    return { agent: text(run.agentName) ?? "an agent", stopped: answer.status < 400, ...(answer.status < 400 ? {} : { why: text(record(answer.body).error) }) };
  }));
  return outcomes;
}

const listed = (names: string[]) => names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

export const workingTools: CommanderTool[] = [
  {
    name: "create_task", readOnly: false,
    description: "Give work to an agent, or record it, as a task. Write the description as a clear brief: what is wanted, why, and how it will be judged. With an agent and start left on, the agent begins at once; start off keeps the task in the backlog.",
    schema: z.object({
      organization, title: z.string().trim().min(1).max(200), description: z.string().max(20_000).optional(),
      agent: z.string().max(200).optional().describe("Who does it, by name or role. Leave it out for nobody yet."),
      priority: z.enum(ISSUE_PRIORITIES).default("medium"),
      project: z.string().max(200).optional().describe("The project it belongs to, by name."),
      start: z.boolean().default(true).describe("Off keeps it in the backlog instead of starting it."),
    }).strict(),
    label: (args) => text(args.agent) ? `Creating a task for ${said(args.agent)}` : "Creating a task",
    async run(args, { api }) {
      const look = directory(api);
      let scope = await look.scope(args.organization);
      const body: Record<string, unknown> = {
        title: args.title, priority: args.priority, status: args.start ? "todo" : "backlog",
        ...(text(args.description) ? { description: args.description } : {}),
      };
      let assignee: Record<string, unknown> | null = null;
      if (text(args.agent)) {
        const found = await look.agent(scope, String(args.agent));
        assignee = found.item.agent;
        scope = [found.item.org];
        body.assigneeAgentId = assignee.id;
      }
      if (text(args.project)) {
        const found = await look.project(scope, String(args.project));
        scope = [found.item.org];
        body.projectId = found.item.project.id;
      }
      const org = scope.length === 1 ? scope[0]! : await look.oneOrganization(args.organization);
      const task = record(await call(api, "POST", `/companies/${org.id}/issues`, body));
      const waiting = assignee && IDLE[String(assignee.status)] ? `${assignee.name} is ${IDLE[String(assignee.status)]}, so nothing happens until that changes.` : null;
      return {
        created: await taskSummary(look, org, task),
        ...(waiting ? { note: waiting } : args.start && assignee ? { note: `${assignee.name} starts on it; the answer comes in the task later.` } : {}),
        ...look.understood(),
      };
    },
  },
  {
    name: "update_task", readOnly: false,
    description: "Change a task: its title, description, state, priority, agent or project. Name the task by key or words of its title. \"nobody\" as agent takes it off its agent.",
    schema: z.object({
      task: z.string().min(1).max(300), organization,
      title: z.string().trim().min(1).max(200).optional(), description: z.string().max(20_000).optional(),
      status: z.enum(ISSUE_STATUSES).optional(), priority: z.enum(ISSUE_PRIORITIES).optional(),
      agent: z.string().max(200).optional(), project: z.string().max(200).optional(),
    }).strict(),
    label: (args) => `Changing the task ${said(args.task)}`,
    async run(args, { api }) {
      const look = directory(api);
      const found = await look.task(await look.scope(args.organization), String(args.task));
      const { task, org } = found.item;
      const change: Record<string, unknown> = {};
      for (const field of ["title", "description", "status", "priority"] as const) if (args[field] !== undefined) change[field] = args[field];
      if (text(args.agent)) {
        if (/^(nobody|no one|none|unassigned)$/i.test(String(args.agent).trim())) change.assigneeAgentId = null;
        else {
          const agent = await look.agent([org], String(args.agent));
          change.assigneeAgentId = agent.item.agent.id;
        }
      }
      if (text(args.project)) {
        const project = await look.project([org], String(args.project));
        change.projectId = project.item.project.id;
      }
      if (!Object.keys(change).length) throw new ToolProblem("Say what to change: title, description, status, priority, agent or project.");
      return { updated: await taskSummary(look, org, record(await call(api, "PATCH", `/issues/${task.id}`, change))), ...look.understood() };
    },
  },
  {
    name: "comment_on_task", readOnly: false,
    description: "Add a comment to a task in the operator's name. The task's agent reads it and may start working again.",
    schema: z.object({ task: z.string().min(1).max(300), organization, text: z.string().trim().min(1).max(20_000) }).strict(),
    label: (args) => `Commenting on ${said(args.task)}`,
    async run(args, { api }) {
      const look = directory(api);
      const found = await look.task(await look.scope(args.organization), String(args.task));
      const { task, org } = found.item;
      await call(api, "POST", `/issues/${task.id}/comments`, { body: args.text });
      return { commentedOn: await taskSummary(look, org, task), ...look.understood() };
    },
  },
  {
    name: "message_agent", readOnly: false,
    description: "Send a message to an agent in the operator's chat with it, for questions and quick requests that need no task. Returns at once; the agent answers in the chat later, which read_chat shows.",
    schema: z.object({ agent: z.string().min(1).max(200), organization, text: z.string().trim().min(1).max(20_000) }).strict(),
    label: (args) => `Writing to ${said(args.agent)}`,
    async run(args, { api }) {
      const look = directory(api);
      const found = await look.agent(await look.scope(args.organization), String(args.agent));
      const { agent, org } = found.item;
      const chat = record(await call(api, "POST", `/companies/${org.id}/chats/${agent.id}`, {}));
      // A finished conversation picks up again with a new message, as on the chat page.
      const reopen = ["done", "cancelled", "blocked"].includes(String(chat.status)) ? { reopen: true } : {};
      // The server takes a chat message only with a request id, which keeps a retry from sending it twice.
      await call(api, "POST", `/issues/${segment(chat.id)}/comments`, { body: args.text, ...reopen, clientRequestId: randomUUID() });
      return {
        sentTo: `${agent.name} in ${org.name}`,
        note: IDLE[String(agent.status)] ? `${agent.name} is ${IDLE[String(agent.status)]}, so the answer waits until that changes.` : "The answer comes in the chat later.",
        ...look.understood(),
      };
    },
  },
  {
    name: "control_agent", readOnly: false,
    description: "Wake an agent so that it looks at its work now, pause it so that it starts nothing new, or resume a paused one.",
    schema: z.object({
      agent: z.string().min(1).max(200), organization, action: z.enum(["wake", "pause", "resume"]),
      reason: z.string().max(500).optional().describe("For waking: what it should look at."),
    }).strict(),
    label: (args) => `${args.action === "pause" ? "Pausing" : args.action === "resume" ? "Resuming" : "Waking"} ${said(args.agent)}`,
    async run(args, { api }) {
      const look = directory(api);
      const found = await look.agent(await look.scope(args.organization), String(args.agent));
      const { agent, org } = found.item;
      if (args.action === "wake") {
        await call(api, "POST", `/agents/${agent.id}/wakeup`, { source: "on_demand", triggerDetail: "manual", ...(text(args.reason) ? { reason: args.reason } : {}) });
      } else {
        await call(api, "POST", `/agents/${agent.id}/${args.action}`, {});
      }
      const after = record(await call(api, "GET", `/agents/${agent.id}`));
      return { agent: `${agent.name} in ${org.name}`, state: after.status ?? null, ...look.understood() };
    },
  },
  {
    name: "stop_work", readOnly: false,
    description: "Stop work now: what an agent is running, what runs on a task, or with neither, everything in an organization (its emergency stop, which also keeps new work from starting until the operator resumes it).",
    schema: z.object({ organization, agent: z.string().max(200).optional(), task: z.string().max(300).optional() }).strict()
      .refine((args) => !(args.agent && args.task), { message: "Name an agent or a task, not both." }),
    label: (args) => text(args.agent) ? `Stopping ${said(args.agent)}` : text(args.task) ? `Stopping the work on ${said(args.task)}` : `Stopping everything in ${said(args.organization) || "the organization"}`,
    async run(args, context) {
      const look = directory(context.api);
      const scope = await look.scope(args.organization);
      if (text(args.agent)) {
        const found = await look.agent(scope, String(args.agent));
        const { agent, org } = found.item;
        const live = rows(await call(context.api, "GET", `/companies/${org.id}/live-runs?minCount=0`)).filter((run) => run.agentId === agent.id);
        return { agent: `${agent.name} in ${org.name}`, ...(live.length ? { runs: await cancelRuns(context.api, live) } : { message: `${agent.name} was not running anything.` }),
          ...look.understood() };
      }
      if (text(args.task)) {
        const found = await look.task(scope, String(args.task));
        const { task } = found.item;
        const live = rows(await call(context.api, "GET", `/issues/${task.id}/live-runs`));
        return { task: `${task.identifier} "${task.title}"`, ...(live.length ? { runs: await cancelRuns(context.api, live) } : { message: "Nothing was running on it." }),
          ...look.understood() };
      }
      const org = await look.oneOrganization(args.organization);
      await call(context.api, "POST", `/companies/${org.id}/emergency-stop`, { reason: `Stopped by the operator through ${COMMANDER_PERSONA_NAMES[context.persona]}.` });
      return { stopped: org.name, note: "Every agent of it is stopped and nothing new starts until the operator resumes the organization.", ...look.understood() };
    },
  },
  {
    name: "resume_work", readOnly: false,
    description: "Let an organization work again after its emergency stop, or with none named, every organization that is stopped. Nothing happens yet: the operator is asked to confirm, by voice or button. For one paused agent use control_agent.",
    schema: z.object({ organization }).strict(),
    label: (args) => `Preparing to let ${said(args.organization) || "everything"} work again`,
    async run(args, context) {
      const look = directory(context.api);
      const scope = await look.scope(args.organization);
      const stopped = scope.filter((org) => org.pauseReason === "emergency_stop");
      if (!stopped.length) {
        const [org] = text(args.organization) ? scope : [];
        if (org?.pauseReason === "budget") throw new ToolProblem(`${org.name} is paused because its budget is used up. It works again once the budget is higher.`);
        throw new ToolProblem(org ? `${org.name} is not stopped${org.status === "active" ? "" : `, it is ${org.status}`}.` : "No organization is stopped.");
      }
      const names = listed(stopped.map((org) => org.name));
      context.plan({
        action: `Let ${names} work again?`,
        detail: "This lifts the emergency stop. Agents paused by hand stay paused.",
        dangerous: false,
        requests: stopped.map((org) => ({
          method: "POST", path: `/companies/${org.id}/emergency-resume`, body: { reason: `Resumed by the operator through ${COMMANDER_PERSONA_NAMES[context.persona]}.` },
        })),
      });
      return { planned: `Let ${names} work again`, ...look.understood() };
    },
  },
  {
    name: "decide_approval", readOnly: false,
    description: "Approve or reject a request that waits for the operator, such as a hire or a strategy. Nothing happens yet: the operator is asked to confirm, by voice or button.",
    schema: z.object({
      request: z.string().min(1).max(300).describe("Words that name the request: who asked, for what."),
      organization, decision: z.enum(["approve", "reject"]), note: z.string().max(2_000).optional().describe("Why, for the agent that asked."),
    }).strict(),
    label: (args) => `${args.decision === "reject" ? "Preparing to reject" : "Preparing to approve"} ${said(args.request)}`,
    async run(args, context) {
      const look = directory(context.api);
      const waiting = (await Promise.all((await look.scope(args.organization)).map(async (org) =>
        Promise.all(rows(await call(context.api, "GET", `/companies/${org.id}/approvals?status=pending`)).map(async (approval) =>
          ({ approval, org, ...describeRequest(approval, await look.agentName(org, approval.requestedByAgentId), await look.agentName(org, record(approval.payload).reportsTo)) })))))).flat();
      if (!waiting.length) throw new ToolProblem("No request waits for a decision.");
      const twice = (label: string, id: string) => waiting.filter((other) => other.label === label && other.org.id === id).length > 1;
      const pending = waiting.map((entry) => ({ ...entry, label: twice(entry.label, entry.org.id) ? `${entry.label}, asked ${askedAt(entry.approval.createdAt)}` : entry.label }));
      const found = look.noted(pickOne(pending, ({ label, names }) => [label, ...names], String(args.request), "waiting request", ({ label, org }) => `${label} in ${org.name}`),
        String(args.request), ({ label }) => label);
      const { approval, org, label, detail } = found.item;
      if (approval.type === "budget_override_required") {
        const incidents = rows(record(await call(context.api, "GET", `/companies/${org.id}/budgets/overview`)).activeIncidents);
        const incident = incidents.find((candidate) => candidate.approvalId === approval.id);
        throw new ToolProblem(`${detail} That is neither approved nor rejected: ask the operator for the new amount, then use call_operation with "POST /companies/{companyId}/budget-incidents/{incidentId}/resolve", incidentId "${incident?.id ?? "from GET /companies/{companyId}/budgets/overview"}" and the body { action: "raise_budget_and_resume", amount: the new amount in cents }.`);
      }
      const verb = args.decision === "approve" ? "Approve" : "Reject";
      context.plan({
        action: `${verb} ${label} in ${org.name}?`,
        detail: [detail, text(args.note) ? `Note to the requester: ${cut(args.note, 300)}` : null].filter(Boolean).join(" ") || null,
        dangerous: false,
        requests: [{ method: "POST", path: `/approvals/${segment(approval.id)}/${args.decision}`, body: text(args.note) ? { decisionNote: args.note } : {} }],
      });
      return { planned: `${verb} ${label} in ${org.name}`, ...look.understood() };
    },
  },
  {
    name: "hire_agent", readOnly: false,
    description: "Hire a new agent into an organization. Nothing happens yet: the operator is asked to confirm, by voice or button.",
    schema: z.object({
      organization, name: z.string().trim().min(1).max(100), role: z.enum(AGENT_ROLES).default("general"),
      title: z.string().max(200).optional(), reportsTo: z.string().max(200).optional().describe("Its manager, by name or role."),
      capabilities: z.string().max(4_000).optional().describe("What it is good at and is for."),
      engine: z.enum(["claude", "codex"]).default("claude").describe("The program it thinks with, on this computer's sign-in."),
      monthlyBudgetDollars: z.number().min(0).max(100_000).optional(),
    }).strict(),
    label: (args) => `Preparing to hire ${said(args.name)}`,
    async run(args, context) {
      const look = directory(context.api);
      let scope = await look.scope(args.organization);
      let manager: { id: unknown; name: unknown } | null = null;
      if (text(args.reportsTo)) {
        const found = await look.agent(scope, String(args.reportsTo));
        manager = found.item.agent as { id: unknown; name: unknown };
        scope = [found.item.org];
      }
      const org = scope.length === 1 ? scope[0]! : await look.oneOrganization(args.organization);
      const budgetCents = args.monthlyBudgetDollars === undefined ? undefined : Math.round(Number(args.monthlyBudgetDollars) * 100);
      const role = String(args.role);
      context.plan({
        action: `Hire ${args.name} as ${text(args.title) ?? (role === "general" ? "an agent" : role)} in ${org.name}${manager ? `, reporting to ${manager.name}` : ""}?`,
        detail: [
          `Thinks with ${args.engine === "codex" ? "Codex" : "Claude"}.`,
          budgetCents === undefined ? "No monthly budget." : `Budget ${money(budgetCents)} a month.`,
          text(args.capabilities) ? `For: ${cut(args.capabilities, 300)}` : null,
        ].filter(Boolean).join(" "),
        dangerous: false,
        requests: [{
          method: "POST", path: `/companies/${org.id}/agent-hires`,
          body: {
            name: args.name, role, adapterType: args.engine === "codex" ? "codex_local" : "claude_local",
            ...(text(args.title) ? { title: args.title } : {}), ...(manager ? { reportsTo: manager.id } : {}),
            ...(text(args.capabilities) ? { capabilities: args.capabilities } : {}), ...(budgetCents === undefined ? {} : { budgetMonthlyCents: budgetCents }),
          },
        }],
      });
      return { planned: `Hire ${args.name} in ${org.name}`, ...look.understood() };
    },
  },
];
