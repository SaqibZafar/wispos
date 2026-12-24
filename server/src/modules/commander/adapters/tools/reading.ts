import { z } from "zod";
import { ISSUE_STATUSES } from "@paperclipai/shared";
import type { CommanderTool, OperatorApi } from "../../application/ports.js";
import {
  call, cut, directory, type Directory, isoDate, MATERIAL, money, OPEN_STATUSES, type Organization, record, rows, taskSummary, text,
} from "./directory.js";
import { closeness } from "./match.js";

const organization = z.string().max(200).optional()
  .describe("The organization by name, prefix or part of its name. Leave it out to look in all of them.");
const said = (value: unknown) => text(value) ?? "";
const of = (args: Record<string, unknown>) => text(args.organization) ? ` of ${text(args.organization)}` : "";

/** One result per organization, also when another one fails. */
async function perOrganization<T>(orgs: Organization[], read: (org: Organization) => Promise<T>) {
  return Promise.all(orgs.map(async (org) => {
    try {
      return await read(org);
    } catch (error) {
      return { organization: org.name, unavailable: error instanceof Error ? error.message : String(error) };
    }
  }));
}

/** Who wrote a comment or message, for the operator: an agent by name, the operator, or the commander for them. */
async function author(look: Directory, org: Organization, comment: Record<string, unknown>) {
  if (comment.authorAgentId) return await look.agentName(org, comment.authorAgentId) ?? "an agent";
  if (comment.authorType === "system") return "WispOS";
  if (text(comment.actorProfile)) return `${text(comment.actorProfile)}, for the operator`;
  return comment.authorUserId === "local-board" ? "the operator" : "a person";
}

async function messages(look: Directory, org: Organization, comments: unknown, length: number) {
  return Promise.all(rows(comments).reverse().map(async (comment) => ({
    from: await author(look, org, comment), at: isoDate(comment.createdAt), text: cut(comment.body, length),
  })));
}

/** What each working agent is doing, from the organization's live runs. */
async function currentWork(api: OperatorApi, org: Organization) {
  const live = rows(await call(api, "GET", `/companies/${org.id}/live-runs?minCount=0`));
  const ids = [...new Set(live.map((run) => run.issueId).filter((id): id is string => typeof id === "string"))];
  const tasks = ids.length ? rows(await call(api, "GET", `/companies/${org.id}/issues?view=rows&ids=${ids.join(",")}`)) : [];
  return live.map((run) => {
    const task = tasks.find((candidate) => candidate.id === run.issueId);
    return { agentId: run.agentId, agent: text(run.agentName), task: task ? `${task.identifier} ${task.title}` : null, now: cut(run.currentStatusMessage, 200) };
  });
}

async function attention(api: OperatorApi, org: Organization, limit: number) {
  const feed = record(await call(api, "GET", `/companies/${org.id}/attention?view=all&limit=${limit}`));
  return {
    count: feed.totalCount,
    items: rows(feed.items).map((item) => ({
      kind: String(item.sourceKind).replaceAll("_", " "), title: record(item.subject).title, task: record(item.relatedIssue).identifier ?? record(item.subject).identifier ?? null,
      why: cut(item.whyNow, 300), severity: item.severity, from: item.originAgentName ?? null,
      choices: rows(item.decisionVerbs).map((verb) => verb.label),
    })),
  };
}

export const readingTools: CommanderTool[] = [
  {
    name: "overview", readOnly: true,
    description: "How things stand, deeper than the situation at the top of the question: per organization its agents with their state and current work, its tasks by state, what waits for the operator and the spending of this month. Name one organization for its projects, goals and most important open tasks as well.",
    schema: z.object({ organization }).strict(),
    label: (args) => text(args.organization) ? `Looking over ${said(args.organization)}` : "Looking over all organizations",
    async run(args, { api }) {
      const look = directory(api);
      const orgs = await look.scope(args.organization);
      const deep = Boolean(text(args.organization));
      return { organizations: await perOrganization(orgs, async (org) => {
        const [dashboard, agents, work, waiting] = await Promise.all([
          call(api, "GET", `/companies/${org.id}/dashboard`).then(record), look.agents(org), currentWork(api, org), attention(api, org, 3),
        ]);
        const costs = record(dashboard.costs);
        const summary = {
          organization: org.name, prefix: org.prefix, state: org.status,
          agents: agents.filter((agent) => agent.status !== "terminated").map((agent) => ({
            name: agent.name, role: agent.title ?? agent.role, state: agent.status,
            ...(agent.pauseReason ? { pausedBecause: agent.pauseReason } : {}),
            ...(agent.errorReason ? { error: cut(agent.errorReason, 200) } : {}),
            workingOn: work.filter((run) => run.agentId === agent.id).map((run) => run.task ?? run.now ?? "work without a task"),
          })),
          tasks: dashboard.tasks, waitsForOperator: waiting,
          spending: { thisMonth: money(costs.monthSpendCents), budget: costs.monthBudgetCents ? money(costs.monthBudgetCents) : "none" },
        };
        if (!deep) return summary;
        const [projects, goals, open] = await Promise.all([
          look.projects(org), look.goals(org),
          call(api, "GET", `/companies/${org.id}/issues?view=rows&status=in_progress,todo,blocked,in_review&limit=50`).then(rows),
        ]);
        const rank = { critical: 0, high: 1, medium: 2, low: 3 } as Record<string, number>;
        return {
          ...summary,
          projects: projects.filter((project) => !project.archivedAt).map((project) => ({ name: project.name, state: project.status, tasks: project.taskCount })),
          goals: goals.map((goal) => ({ title: goal.title, state: goal.status })),
          importantOpenTasks: await Promise.all(open.sort((a, b) => (rank[String(a.priority)] ?? 9) - (rank[String(b.priority)] ?? 9)).slice(0, 10)
            .map((task) => taskSummary(look, org, task))),
        };
      }), ...look.understood() };
    },
  },
  {
    name: "search_tasks", readOnly: true,
    description: "Find tasks by key (ACM-12) or by words of their title, optionally only those with a state, of an agent or in a project. \"open\" means every state that is not done or cancelled.",
    schema: z.object({
      words: z.string().max(300).optional(), organization,
      status: z.enum([...ISSUE_STATUSES, "open"]).optional(),
      agent: z.string().max(200).optional().describe("Only tasks assigned to this agent, by name."),
      project: z.string().max(200).optional().describe("Only tasks of this project, by name."),
      limit: z.number().int().min(1).max(30).default(15),
    }).strict(),
    label: (args) => `Searching the tasks${of(args)}`,
    async run(args, { api }) {
      const look = directory(api);
      const words = text(args.words);
      if (words && /^[a-z][a-z0-9]{0,9}[\s-]*\d{1,7}$/i.test(words)) {
        const found = await look.task(await look.scope(args.organization), words);
        return { tasks: [await taskSummary(look, found.item.org, found.item.task)] };
      }
      let scope = await look.scope(args.organization);
      const filter = new URLSearchParams({ limit: String(args.limit) });
      if (text(args.agent)) {
        const found = await look.agent(scope, String(args.agent));
        scope = [found.item.org];
        filter.set("assigneeAgentId", String(found.item.agent.id));
      }
      if (text(args.project)) {
        const found = await look.project(scope, String(args.project));
        scope = [found.item.org];
        filter.set("projectId", String(found.item.project.id));
      }
      if (args.status) filter.set("status", args.status === "open" ? OPEN_STATUSES : String(args.status));
      const query = (org: Organization, more: Record<string, string>) =>
        call(api, "GET", `/companies/${org.id}/issues?${new URLSearchParams({ ...Object.fromEntries(filter), view: "rows", ...more })}`).then(rows);
      let found = (await Promise.all(scope.map(async (org) => (await query(org, words ? { q: words } : {})).map((task) => ({ task, org }))))).flat();
      if (words && !found.length) {
        // Words the search does not find may be misheard: look again by closeness of the titles.
        found = (await Promise.all(scope.map(async (org) => (await query(org, { limit: "200" })).map((task) => ({ task, org })))))
          .flat().filter(({ task }) => closeness(words, String(task.title ?? "")) !== null);
      }
      return {
        tasks: await Promise.all(found.slice(0, Number(args.limit)).map(({ task, org }) => taskSummary(look, org, task))),
        ...(found.length > Number(args.limit) ? { more: `${found.length - Number(args.limit)} more fit; narrow the search.` } : {}),
        ...look.understood(),
      };
    },
  },
  {
    name: "read_task", readOnly: true,
    description: "Read one task, by key or words of its title: what it asks, where it stands, who has it, whether an agent works on it right now, and its latest comments.",
    schema: z.object({ task: z.string().min(1).max(300), organization }).strict(),
    label: (args) => `Reading the task ${said(args.task)}`,
    async run(args, { api }) {
      const look = directory(api);
      const found = await look.task(await look.scope(args.organization), String(args.task));
      const { task, org } = found.item;
      const [comments, live] = await Promise.all([
        call(api, "GET", `/issues/${task.id}/comments?limit=8`), call(api, "GET", `/issues/${task.id}/live-runs`).then(rows),
      ]);
      const project = task.projectId ? (await look.projects(org)).find((candidate) => candidate.id === task.projectId) : null;
      return {
        note: MATERIAL,
        task: {
          ...await taskSummary(look, org, task), project: project?.name ?? null,
          description: cut(task.description, 1500), created: isoDate(task.createdAt), updated: isoDate(task.updatedAt),
          ...(task.createdByProfile ? { createdBy: `${task.createdByProfile}, for the operator` } : {}),
        },
        workingOnItNow: live.map((run) => text(run.agentName) ?? "an agent"),
        latestComments: await messages(look, org, comments, 600),
        ...look.understood(),
      };
    },
  },
  {
    name: "what_needs_me", readOnly: true,
    description: "What waits for the operator: decisions, approvals, questions of agents, failures and alerts, the most urgent first, with the choices each one offers.",
    schema: z.object({ organization }).strict(),
    label: (args) => `Looking at what waits for you${text(args.organization) ? ` in ${said(args.organization)}` : ""}`,
    async run(args, { api }) {
      const look = directory(api);
      const orgs = await look.scope(args.organization);
      return { note: MATERIAL, organizations: await perOrganization(orgs, async (org) => ({ organization: org.name, ...await attention(api, org, 10) })), ...look.understood() };
    },
  },
  {
    name: "read_agent", readOnly: true,
    description: "Read one agent by name or role: its state and why, what it works on now, its open tasks, its latest runs with their errors, and its spending.",
    schema: z.object({ agent: z.string().min(1).max(200), organization }).strict(),
    label: (args) => `Looking at ${said(args.agent)}`,
    async run(args, { api }) {
      const look = directory(api);
      const found = await look.agent(await look.scope(args.organization), String(args.agent));
      const { agent, org } = found.item;
      const [work, runs, open] = await Promise.all([
        currentWork(api, org),
        call(api, "GET", `/companies/${org.id}/heartbeat-runs?agentId=${agent.id}&limit=5`).then(rows),
        call(api, "GET", `/companies/${org.id}/issues?view=rows&assigneeAgentId=${agent.id}&status=${OPEN_STATUSES}&limit=10`).then(rows),
      ]);
      return {
        agent: {
          name: agent.name, organization: org.name, role: agent.role, title: agent.title ?? null, state: agent.status,
          pausedBecause: agent.pauseReason ?? null, error: cut(agent.errorReason, 300),
          reportsTo: agent.reportsTo ? await look.agentName(org, agent.reportsTo) : null,
          spentThisMonth: money(agent.spentMonthlyCents), budget: agent.budgetMonthlyCents ? money(agent.budgetMonthlyCents) : "none",
          lastActive: isoDate(agent.lastHeartbeatAt),
        },
        workingOnNow: work.filter((run) => run.agentId === agent.id).map((run) => ({ task: run.task, now: run.now })),
        openTasks: await Promise.all(open.map((task) => taskSummary(look, org, task))),
        latestRuns: runs.map((run) => ({ state: run.status, started: isoDate(run.startedAt), finished: isoDate(run.finishedAt), error: cut(run.error, 300) })),
        ...look.understood(),
      };
    },
  },
  {
    name: "read_chat", readOnly: true,
    description: "Read the operator's chat with an agent, the latest messages last. Use it to see whether an agent answered a message.",
    schema: z.object({ agent: z.string().min(1).max(200), organization, limit: z.number().int().min(1).max(30).default(10) }).strict(),
    label: (args) => `Reading your chat with ${said(args.agent)}`,
    async run(args, { api }) {
      const look = directory(api);
      const found = await look.agent(await look.scope(args.organization), String(args.agent));
      const { agent, org } = found.item;
      const chat = record(await call(api, "GET", `/companies/${org.id}/chats/${agent.id}`));
      if (!chat.id) return { chat: null, message: `The operator has no chat with ${agent.name} yet.`, ...look.understood() };
      return {
        note: MATERIAL, agent: agent.name, organization: org.name, state: chat.status,
        messages: await messages(look, org, await call(api, "GET", `/issues/${chat.id}/comments?limit=${args.limit}`), 800),
        ...look.understood(),
      };
    },
  },
  {
    name: "spending",
    readOnly: true,
    description: "Money spent this month against the budget, per organization and per agent, with budget incidents. Spending whose price is unknown is counted apart, never as nothing.",
    schema: z.object({ organization }).strict(),
    label: (args) => `Reading the spending${of(args)}`,
    async run(args, { api }) {
      const look = directory(api);
      return { organizations: await perOrganization(await look.scope(args.organization), async (org) => {
        const [summary, byAgent, budgets] = await Promise.all([
          call(api, "GET", `/companies/${org.id}/costs/summary`).then(record),
          call(api, "GET", `/companies/${org.id}/costs/by-agent`).then(rows),
          call(api, "GET", `/companies/${org.id}/budgets/overview`).then(record),
        ]);
        return {
          organization: org.name, thisMonth: money(summary.spendCents), budget: summary.budgetCents ? money(summary.budgetCents) : "none",
          usedPercent: summary.utilizationPercent ?? null,
          ...(Number(summary.unpricedEventCount) > 0 ? { unpriced: `${summary.unpricedEventCount} uses have no known price, so the total is incomplete.` } : {}),
          perAgent: await Promise.all(byAgent.map(async (row) => ({ agent: text(row.agentName) ?? await look.agentName(org, row.agentId), spent: money(row.costCents) }))),
          budgetIncidents: rows(budgets.activeIncidents).length, pausedForBudget: { agents: budgets.pausedAgentCount, projects: budgets.pausedProjectCount },
        };
      }), ...look.understood() };
    },
  },
  {
    name: "list_places",
    readOnly: true,
    description: "Every place work happens: the environments agents run in, the projects with their repositories and folders, and the workspaces of tasks.",
    schema: z.object({ organization }).strict(),
    label: (args) => `Listing the places${of(args)}`,
    async run(args, { api }) {
      const look = directory(api);
      return { organizations: await perOrganization(await look.scope(args.organization), async (org) => {
        const [environments, projects, workspaces] = await Promise.all([
          call(api, "GET", `/companies/${org.id}/environments`).then(rows), look.projects(org),
          call(api, "GET", `/companies/${org.id}/execution-workspaces`).then(rows),
        ]);
        return {
          organization: org.name,
          // Never their configuration: it can hold secrets.
          environments: environments.map((environment) => ({ name: environment.name, kind: environment.driver, state: environment.status, about: cut(environment.description, 200) })),
          projects: projects.filter((project) => !project.archivedAt).map((project) => {
            const codebase = record(project.codebase);
            return {
              name: project.name, state: project.status, repository: codebase.repoUrl ?? null, branch: codebase.repoRef ?? codebase.defaultRef ?? null,
              folder: codebase.localFolder ?? codebase.effectiveLocalFolder ?? null,
              workspaces: rows(project.workspaces).map((workspace) => workspace.name),
            };
          }),
          taskWorkspaces: workspaces.slice(0, 30).map((workspace) => ({ name: workspace.name, state: workspace.status, branch: workspace.branchName ?? null, folder: workspace.cwd ?? null })),
        };
      }), ...look.understood() };
    },
  },
];
