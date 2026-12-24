import type { OperatorApi, Situation } from "../application/ports.js";
import { call, directory, money, type Organization, record, rows, text } from "./tools/directory.js";

/** With more organizations than this, the quiet ones get one line each. */
const DETAILED = 10;
const STANDSTILL: Record<string, string> = {
  emergency_stop: "stopped by the operator, nothing new starts until it is resumed", budget: "paused because its budget is used up",
};
const STATES = ["running", "active", "idle", "paused", "error", "pending_approval"] as const;

interface Facts {
  org: Organization;
  agents: Record<string, unknown>[];
  working: Array<{ agent: string; task: string | null }>;
  tasks: Record<string, unknown>;
  waiting: { count: number; urgent: string[] };
  costs: Record<string, unknown>;
}

async function facts(api: OperatorApi, org: Organization): Promise<Facts> {
  const [dashboard, agents, live, attention] = await Promise.all([
    call(api, "GET", `/companies/${org.id}/dashboard`).then(record),
    call(api, "GET", `/companies/${org.id}/agents`).then(rows),
    call(api, "GET", `/companies/${org.id}/live-runs?minCount=0`).then(rows),
    call(api, "GET", `/companies/${org.id}/attention?view=all&limit=3`).then(record),
  ]);
  const ids = [...new Set(live.map((run) => run.issueId).filter((id): id is string => typeof id === "string"))];
  const tasks = ids.length ? rows(await call(api, "GET", `/companies/${org.id}/issues?view=rows&ids=${ids.join(",")}`)) : [];
  return {
    org, agents: agents.filter((agent) => agent.status !== "terminated"),
    working: live.map((run) => {
      const task = tasks.find((candidate) => candidate.id === run.issueId);
      return { agent: text(run.agentName) ?? "an agent", task: task ? `${task.identifier} ${task.title}` : null };
    }).sort((a, b) => a.agent.localeCompare(b.agent) || String(a.task).localeCompare(String(b.task))),
    tasks: record(dashboard.tasks),
    waiting: { count: Number(attention.totalCount ?? 0), urgent: rows(attention.items).map((item) => text(record(item.subject).title)).filter((title): title is string => Boolean(title)) },
    costs: record(dashboard.costs),
  };
}

const busy = (f: Facts) => f.working.length > 0 || f.waiting.count > 0 || Number(f.tasks.blocked ?? 0) > 0 || f.agents.some((agent) => agent.status === "error");

function describeOrganization(f: Facts, detailed: boolean): string {
  const head = `${f.org.name} (${f.org.prefix})${f.org.status === "active" ? "" : `, ${STANDSTILL[f.org.pauseReason ?? ""] ?? f.org.status}`}`;
  const counts = STATES.map((state) => [state.replace("_", " "), f.agents.filter((agent) => agent.status === state).length] as const)
    .filter(([, count]) => count > 0).map(([state, count]) => `${count} ${state}`).join(", ");
  const spent = money(f.costs.monthSpendCents);
  const budget = Number(f.costs.monthBudgetCents) > 0 ? ` of ${money(f.costs.monthBudgetCents)}` : "";
  const tasks = `tasks: ${Number(f.tasks.open ?? 0)} open, ${Number(f.tasks.inProgress ?? 0)} in progress, ${Number(f.tasks.blocked ?? 0)} blocked`;
  if (!detailed) return `- ${head}: ${f.agents.length} agent${f.agents.length === 1 ? "" : "s"}, ${tasks}, nothing running, nothing waits for you.`;
  const lines = [`- ${head}: agents ${counts || "none"}; ${tasks}; spent this month ${spent}${budget}.`];
  for (const run of f.working) lines.push(`  - ${run.agent} works on ${run.task ?? "something without a task"}`);
  const errors = f.agents.filter((agent) => agent.status === "error").map((agent) => String(agent.name));
  if (errors.length) lines.push(`  - In error: ${errors.join(", ")}`);
  if (f.waiting.count) lines.push(`  - ${f.waiting.count} waiting for you${f.waiting.urgent.length ? `, the most urgent: ${f.waiting.urgent.join("; ")}` : ""}`);
  return lines.join("\n");
}

/** What the operator is looking at, when it is one thing: a task, an agent or a project. */
async function onScreenLine(api: OperatorApi, org: Organization | undefined, path: string | null): Promise<string | null> {
  if (!org) return null;
  const [, , kind, key] = (path ?? "").split(/[/?#]/);
  if (kind === "issues" && key) {
    const answer = await api.request("GET", `/issues/${encodeURIComponent(key)}`);
    const task = record(answer.body);
    if (answer.status < 400 && task.identifier) return `On screen: ${org.name}, the task ${task.identifier} "${task.title}" (${String(task.status).replaceAll("_", " ")}).`;
  }
  if ((kind === "agents" || kind === "chats") && key) {
    const agent = rows(await call(api, "GET", `/companies/${org.id}/agents`)).find((candidate) => candidate.id === key || candidate.urlKey === key);
    if (agent) return `On screen: ${org.name}, ${kind === "chats" ? "the chat with " : ""}the agent ${agent.name} (${String(agent.status).replaceAll("_", " ")}).`;
  }
  if (kind === "projects" && key) {
    const project = rows(await call(api, "GET", `/companies/${org.id}/projects`)).find((candidate) => candidate.urlKey === key || candidate.id === key);
    if (project) return `On screen: ${org.name}, the project ${project.name}.`;
  }
  return `On screen: ${org.name}${path ? `, the page ${path}` : ""}.`;
}

export function createSituation(): Situation {
  return {
    async describe(api, onScreen) {
      const look = directory(api);
      const orgs = await look.organizations();
      if (!orgs.length) return "There is no organization yet.";
      const shown = orgs.filter((org) => org.status !== "archived");
      const all = await Promise.all(shown.map(async (org) => {
        try {
          return await facts(api, org);
        } catch {
          return org;
        }
      }));
      const detailed = all.length <= DETAILED;
      const lines = all.map((entry) => "agents" in entry
        ? describeOrganization(entry, detailed || busy(entry))
        : `- ${entry.name} (${entry.prefix}): its state could not be read just now.`);
      const archived = orgs.length - shown.length;
      const screen = await onScreenLine(api, orgs.find((org) => org.id === onScreen.companyId), onScreen.path).catch(() => null);
      return [
        "Organizations:", ...lines,
        ...(archived ? [`${archived} archived organization${archived === 1 ? "" : "s"} not listed.`] : []),
        ...(screen ? [screen] : []),
      ].join("\n");
    },
  };
}
