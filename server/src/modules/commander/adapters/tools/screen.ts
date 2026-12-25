import { z } from "zod";
import { type CommanderTool, ToolProblem } from "../../application/ports.js";
import { directory, segment, text } from "./directory.js";

/**
 * Fixed pages of an organization, as in `ui/src/features/command/menu/destinations.ts`
 * (the routes of `ui/src/App.tsx`). Only these and the pages of one thing below can be opened.
 */
const PAGES: Record<string, string> = {
  command: "/command", dashboard: "/dashboard", live: "/dashboard/live", tasks: "/issues", decisions: "/decisions",
  inbox: "/inbox", approvals: "/approvals/pending", chats: "/chats", projects: "/projects", goals: "/goals",
  routines: "/routines", artifacts: "/artifacts", search: "/search", agents: "/agents/all", skills: "/skills", apps: "/apps",
  organizations: "/companies", activity: "/activity", runs: "/activity/runs", costs: "/activity/costs", budgets: "/activity/budgets",
  timeline: "/activity/timeline", settings: "/company/settings", interface: "/company/settings/interface",
  members: "/company/settings/members", secrets: "/company/settings/secrets", connections: "/company/settings/connections",
  environments: "/company/settings/instance/environments", plugins: "/company/settings/instance/plugins",
};
const THINGS = ["task", "agent", "chat", "project", "goal"] as const;

export const screenTools: CommanderTool[] = [{
  name: "show_on_screen", readOnly: true,
  description: "Open a page of the app in front of the operator: a task, an agent, the chat with an agent, a project or a goal by its name (page plus name), or one of the fixed pages: "
    + `${Object.keys(PAGES).join(", ")}, and "commander" for your own page with your soul, instructions and memory. Use it when they want to see something.`,
  schema: z.object({
    page: z.enum([...THINGS, ...Object.keys(PAGES), "commander"] as [string, ...string[]]),
    name: z.string().max(300).optional().describe("For task, agent, chat, project and goal: which one, by key or name."),
    organization: z.string().max(200).optional().describe("Whose page. When the operator does not say, the organization on screen."),
  }).strict(),
  looksUp: () => false,
  label: (args) => `Opening ${text(args.name) ?? String(args.page ?? "the page")}`,
  async run(args, { api, show }) {
    const look = directory(api);
    const page = String(args.page);
    const name = text(args.name);
    if (page === "commander") {
      const orgs = text(args.organization) ? await look.scope(args.organization) : [];
      const path = orgs.length === 1 ? `/${segment(orgs[0]!.prefix)}/commander` : "/instance/commander";
      show(path);
      return { opened: "your own page", ...look.understood() };
    }
    if ((THINGS as readonly string[]).includes(page)) {
      if (!name) throw new ToolProblem(`Say which ${page} to open.`);
      const scope = await look.scope(args.organization);
      if (page === "task") {
        const found = await look.task(scope, name);
        const { task, org } = found.item;
        show(`/${segment(org.prefix)}/issues/${segment(task.identifier)}`);
        return { opened: `${task.identifier} "${task.title}"`, ...look.understood() };
      }
      if (page === "agent" || page === "chat") {
        const found = await look.agent(scope, name);
        const { agent, org } = found.item;
        show(`/${segment(org.prefix)}/${page === "chat" ? "chats" : "agents"}/${segment(agent.id)}`);
        return { opened: `${page === "chat" ? "the chat with " : ""}${agent.name} in ${org.name}`, ...look.understood() };
      }
      if (page === "project") {
        const found = await look.project(scope, name);
        const { project, org } = found.item;
        show(`/${segment(org.prefix)}/projects/${segment(project.urlKey ?? project.id)}`);
        return { opened: `the project ${project.name} in ${org.name}`, ...look.understood() };
      }
      const found = await look.goal(scope, name);
      const { goal, org } = found.item;
      show(`/${segment(org.prefix)}/goals/${segment(goal.id)}`);
      return { opened: `the goal ${goal.title} in ${org.name}`, ...look.understood() };
    }
    const org = await look.oneOrganization(args.organization);
    show(`/${segment(org.prefix)}${PAGES[page]}`);
    return { opened: `${page} of ${org.name}`, ...look.understood() };
  },
}];
