import {
  BookOpen, Building2, Check, Flag, FolderOpen, LogOut, MessageCircle, Monitor, Moon, PanelsTopLeft, Plus, Puzzle, Rocket,
  Search, SquarePen, Sun, Unplug, UserPlus, UserRound, Bot, type LucideIcon,
} from "lucide-react";
import type { Agent, IssueStatus } from "@paperclipai/shared";
import { agentChatPinKey, projectPinKey, taskPinKey } from "@/lib/navigation-pin-keys";
import { agentRouteRef, projectRouteRef } from "@/lib/utils";
import { DESTINATIONS, isDestinationAvailable, type DestinationFlag } from "./destinations";

/**
 * Everything the menu offers, as data. The drawing (MenuPanel) only lays it
 * out; the parity test reads the same list.
 */

export const DOCS_URL = "https://docs.paperclip.ing/";
export const FEEDBACK_URL = "https://paperclip.ing/feedback";
export const INVITES_PATH = "/company/settings/members?tab=invites";

export type ClassicTheme = "light" | "dark" | "system";

export type MenuActionId =
  | "new-task" | "search" | "new-agent" | "new-project" | "new-organization" | "setup" | "sign-out" | "classic"
  | `organization:${string}` | `theme:${ClassicTheme}`;

export type SectionId =
  | "commander" | "actions" | "main" | "work" | "audit" | "organization" | "switch" | "account" | "view" | "appearance"
  | "settings" | "plugin-settings" | "system-plugins" | "agents" | "pinned" | "projects" | "recent";

export type ColumnId = "pages" | "organization" | "settings" | "work";

export type Tone = "running" | "paused" | "error" | "idle" | "waiting" | "danger";

export interface MenuEntry {
  /** Unique in the menu. */
  key: string;
  label: string;
  /** Other words that find it. Lower case. */
  names: readonly string[];
  icon?: LucideIcon;
  /** A page of the app, company-relative. */
  to?: string;
  /** A page outside the app, opened in a new tab. */
  href?: string;
  action?: MenuActionId;
  /** A number beside the label: unread chats, decisions, live runs. */
  count?: { value: number; label: string; tone?: Tone };
  /** A word for its state: an agent's, or that something behind it is not saved yet. */
  state?: { label: string; tone: Tone };
  agent?: Agent;
  taskStatus?: IssueStatus;
  /** Shown as checked: the organization you are in, the appearance in use. */
  selected?: boolean;
  /** Its key in the pinned navigation, when it can be pinned. */
  pinKey?: string;
  /** A second way in, beside the row: an agent's chat. */
  side?: { to: string; label: string; icon: LucideIcon };
  /** Small: shown as a chip, several to a line. */
  compact?: boolean;
}

export interface MenuSection {
  id: SectionId;
  title: string;
  column: ColumnId;
  entries: MenuEntry[];
  /** Its data is still on the way: placeholders for this many rows. */
  loadingRows?: number;
  /** Sections below it are already drawn: the room it took while loading stays, so they do not jump. */
  holdsRoom?: boolean;
  /** Shown after the entries while the filter is empty, when the list was cut short. */
  more?: MenuEntry;
}

export interface MenuAgent {
  agent: Agent;
  working: boolean;
  liveRuns: number;
  starred: boolean;
}

export interface MenuProject {
  id: string;
  companyId: string;
  name: string;
  urlKey?: string | null;
  starred: boolean;
}

export interface MenuTask {
  id: string;
  companyId: string;
  title: string;
  identifier: string | null;
  status: IssueStatus;
}

export interface MenuFacts {
  /** The name the commander goes by now, and whether one of its files has text that is not saved yet; null where there is none. */
  commander: { name: string; unsaved: boolean } | null;
  company: { id: string; name: string; issuePrefix: string } | null;
  companies: readonly { id: string; name: string; issuePrefix: string }[];
  flags: Partial<Record<DestinationFlag, boolean>>;
  hidden: ReadonlySet<string>;
  /** The operator's hidden settings are known; links that may be hidden wait for it. */
  hiddenLoaded: boolean;
  hosted: boolean;
  signedIn: boolean;
  /** The light or dark choice of the classic view (this view is always dark). */
  theme?: ClassicTheme;
  counts: {
    unreadChats: number;
    decisions: number;
    inbox: number;
    failedRuns: number;
    approvals: number;
    joinRequests: number;
    liveRuns: number;
  };
  /** Null while loading. */
  agents: readonly MenuAgent[] | null;
  projects: readonly MenuProject[] | null;
  recentTasks: readonly MenuTask[] | null;
  /** Pinned keys in their order, and the tasks a pin may name that are not recent. */
  pins: readonly string[];
  pinnedTasks: readonly MenuTask[];
  canPin: boolean;
  pluginSettingsPages: readonly { key: string; label: string; routePath: string }[] | null;
  systemPlugins: readonly { id: string; label: string }[] | null;
  profilePath: string | null;
}

/** Pages the classic sidebar can pin, under the key it stores. */
export const PINNABLE_PAGES: Readonly<Record<string, string>> = {
  "/search": "/search", "/dashboard": "/dashboard", "/projects": "/projects", "/routines": "/routines",
  "/artifacts": "/artifacts", "/records": "/records", "/agents/all": "/agents/all", "/skills": "/skills",
  "/apps": "/apps", "/activity": "/activity", "/company/settings": "/settings",
};

/** How many rows of each list show before the filter is used. */
export const LIMITS = { agents: 6, projects: 4, recent: 6 } as const;

const AGENT_ORDER = (a: MenuAgent) => (a.working ? 0 : a.agent.status === "error" ? 1 : a.agent.status === "paused" ? 2 : 3);

export function agentState({ agent, working }: MenuAgent): { label: string; tone: Tone } {
  if (working) return { label: "Working", tone: "running" };
  if (agent.status === "error") return { label: "Error", tone: "error" };
  if (agent.status === "pending_approval") return { label: "Waits for approval", tone: "waiting" };
  if (agent.status === "paused") return { label: agent.pauseReason === "budget" ? "Budget paused" : "Paused", tone: "paused" };
  return { label: "Ready", tone: "idle" };
}

const count = (value: number, label: string, tone?: Tone) => (value > 0 ? { value, label, tone } : undefined);

function pageEntries(facts: MenuFacts) {
  const { counts } = facts;
  const conditions = { flags: facts.flags, hidden: facts.hidden, hosted: facts.hosted };
  const signals: Record<string, MenuEntry["count"]> = {
    chats: count(counts.unreadChats, "unread chats", "waiting"),
    decisions: count(counts.decisions, "decisions waiting", "waiting"),
    inbox: count(counts.inbox, "unread", counts.failedRuns > 0 ? "danger" : undefined),
    approvals: count(counts.approvals, "pending approvals", "waiting"),
    live: count(counts.liveRuns, "running now", "running"),
    members: count(counts.joinRequests, "join requests", "waiting"),
    "join-requests": count(counts.joinRequests, "join requests", "waiting"),
  };
  return DESTINATIONS
    // A page the operator may hide waits until the list of hidden pages is known: it never flashes.
    .filter((page) => isDestinationAvailable(page, conditions) && (!page.hiddenKey || facts.hiddenLoaded))
    .filter((page) => page.id !== "join-requests" || counts.joinRequests > 0)
    .map<MenuEntry & { group: string }>((page) => ({
      key: `page:${page.id}`,
      label: page.label,
      names: page.names,
      icon: page.icon,
      to: page.to,
      group: page.group,
      count: signals[page.id],
      pinKey: facts.canPin ? PINNABLE_PAGES[page.to] : undefined,
    }));
}

function agentEntries(facts: MenuFacts): MenuSection {
  const companyId = facts.company?.id ?? "";
  const agents = facts.agents ? [...facts.agents].sort((a, b) =>
    Number(b.starred) - Number(a.starred) || AGENT_ORDER(a) - AGENT_ORDER(b) || a.agent.name.localeCompare(b.agent.name)) : [];
  return {
    id: "agents",
    title: "Agents",
    column: "work",
    loadingRows: facts.agents ? undefined : LIMITS.agents,
    holdsRoom: true,
    entries: agents.map((row) => {
      const ref = agentRouteRef(row.agent);
      return {
        key: `agent:${row.agent.id}`,
        label: row.agent.name,
        names: [row.agent.title ?? "", row.agent.role ?? "", "agent"].map((name) => name.toLowerCase()).filter(Boolean),
        to: `/agents/${ref}`,
        agent: row.agent,
        state: agentState(row),
        count: count(row.liveRuns, "live runs", "running"),
        side: { to: `/chats/${encodeURIComponent(ref)}`, label: `Chat with ${row.agent.name}`, icon: MessageCircle },
        pinKey: facts.canPin && companyId ? agentChatPinKey(companyId, row.agent.id) : undefined,
      };
    }),
    more: { key: "more:agents", label: agents.length ? `All ${agents.length} agents` : "All agents", names: [], to: "/agents/all" },
  };
}

const taskEntry = (task: MenuTask, canPin: boolean, prefix = "task"): MenuEntry => ({
  key: `${prefix}:${task.id}`,
  label: task.title,
  names: task.identifier ? [task.identifier.toLowerCase()] : [],
  to: `/issues/${task.identifier ?? task.id}`,
  taskStatus: task.status,
  pinKey: canPin ? taskPinKey(task.companyId, task.id) : undefined,
});

const projectEntry = (project: MenuProject, canPin: boolean, prefix = "project"): MenuEntry => ({
  key: `${prefix}:${project.id}`,
  label: project.name,
  names: ["project"],
  icon: FolderOpen,
  to: `/projects/${projectRouteRef(project)}/issues`,
  pinKey: canPin ? projectPinKey(project) : undefined,
});

function pinnedEntries(facts: MenuFacts, pages: readonly MenuEntry[]): MenuEntry[] {
  const companyId = facts.company?.id ?? "";
  const byKey = new Map<string, MenuEntry>();
  for (const page of pages) if (page.pinKey) byKey.set(page.pinKey, { ...page, key: `pin:${page.pinKey}` });
  for (const row of facts.agents ?? []) {
    const ref = agentRouteRef(row.agent);
    const key = agentChatPinKey(companyId, row.agent.id);
    byKey.set(key, { key: `pin:${key}`, label: row.agent.name, names: ["chat"], agent: row.agent, to: `/chats/${encodeURIComponent(ref)}`, pinKey: key });
  }
  for (const task of [...facts.pinnedTasks, ...(facts.recentTasks ?? [])]) {
    const entry = taskEntry(task, true, "pin");
    byKey.set(entry.pinKey!, { ...entry, key: `pin:${entry.pinKey}` });
  }
  for (const project of facts.projects ?? []) {
    const entry = projectEntry(project, true, "pin");
    byKey.set(entry.pinKey!, { ...entry, key: `pin:${entry.pinKey}` });
  }
  return facts.pins.flatMap((key) => byKey.get(key) ?? []);
}

function pinnedSection(facts: MenuFacts, pages: readonly MenuEntry[]): MenuSection {
  const entries = pinnedEntries(facts, pages);
  const waiting = !facts.agents || !facts.projects || !facts.recentTasks;
  const companyId = facts.company?.id ?? "";
  const ours = facts.pins.filter((key) => key.startsWith("/") || key.includes(`:${companyId}:`));
  const missing = ours.length - entries.length;
  return { id: "pinned", title: "Pinned", column: "work", entries, loadingRows: waiting && missing > 0 ? missing : undefined, holdsRoom: true };
}

/** Everything the menu offers, for one state of the app. */
export function buildMenu(facts: MenuFacts): MenuSection[] {
  const { company } = facts;
  const pages = pageEntries(facts);
  const group = (name: string) => pages.filter((page) => page.group === name);
  // Under its name, as in the classic sidebars and the palette.
  const present = facts.commander;
  const commander = present === null ? [] : group("commander").map<MenuEntry>((page) => ({
    ...page,
    label: present.name,
    names: [...page.names, page.label.toLowerCase()],
    state: present.unsaved ? { label: "Unsaved changes", tone: "waiting" } : undefined,
  }));
  const invite = facts.hiddenLoaded && !facts.hidden.has("company.members") && !facts.hidden.has("company.invites");

  const actions: MenuEntry[] = [
    { key: "action:new-task", label: "New task", names: ["create task", "add task", "new issue"], icon: SquarePen, action: "new-task" },
    { key: "action:search", label: "Search", names: ["find", "palette", "search everything", "quick search"], icon: Search, action: "search" },
    { key: "action:new-agent", label: "New agent", names: ["hire agent", "create agent", "add agent"], icon: Bot, action: "new-agent" },
    { key: "action:new-project", label: "New project", names: ["create project", "add project"], icon: FolderOpen, action: "new-project" },
    ...(invite ? [{ key: "action:invite", label: "Invite people", names: ["invite", "add people", "add members", "invitations", ...(company ? [`invite people to ${company.name.toLowerCase()}`] : [])], icon: UserPlus, to: INVITES_PATH }] : []),
    { key: "action:connect-apps", label: "Connect apps", names: ["apps", "integrations", "slack", "github", "gmail"], icon: Unplug, to: "/apps" },
  ];

  const switchEntries: MenuEntry[] = facts.companies.map((other) => ({
    key: `organization:${other.id}`,
    label: other.name,
    names: [other.issuePrefix.toLowerCase(), "switch organization", "organisation"],
    icon: other.id === company?.id ? Check : Building2,
    action: `organization:${other.id}` as const,
    selected: other.id === company?.id,
  }));
  if (!facts.hosted) {
    switchEntries.push({ key: "action:new-organization", label: "New organization", names: ["create organization", "add company", "new company", "new organisation"], icon: Plus, action: "new-organization" });
  }

  const account: MenuEntry[] = [
    ...(facts.profilePath ? [{ key: "account:profile", label: "Your profile", names: ["view profile", "me", "my page"], icon: UserRound, to: facts.profilePath }] : []),
    { key: "account:docs", label: "Documentation", names: ["docs", "help", "manual", "guide"], icon: BookOpen, href: DOCS_URL },
    ...(!facts.hosted ? [{ key: "account:feedback", label: "Share feedback", names: ["feedback", "report a problem", "bug"], icon: Flag, href: FEEDBACK_URL }] : []),
    ...(facts.signedIn ? [{ key: "action:sign-out", label: "Sign out", names: ["log out", "logout", "sign off"], icon: LogOut, action: "sign-out" as const }] : []),
  ];

  const view: MenuEntry[] = [
    { key: "action:classic", label: "Classic view", names: ["classic", "original interface", "old interface", "native view"], icon: PanelsTopLeft, action: "classic" },
    ...(company ? [{ key: "action:setup", label: "Setup", names: ["onboarding", "setup wizard", "get started"], icon: Rocket, action: "setup" as const }] : []),
  ];

  // The classic account menu's Appearance: kept here so it can be set without leaving.
  const appearance: MenuEntry[] = ([
    ["light", "Light", Sun], ["dark", "Dark", Moon], ["system", "System", Monitor],
  ] as const).map(([id, label, icon]) => ({
    key: `appearance:${id}`,
    label,
    names: ["appearance", "theme", `${id} mode`, `${id} theme`, "classic colors"],
    icon,
    action: `theme:${id}` as const,
    selected: (facts.theme ?? "system") === id,
    compact: true,
  }));

  const pluginPages = facts.pluginSettingsPages;
  const systemPlugins = facts.systemPlugins;
  const showsSystemPlugins = facts.hiddenLoaded && !facts.hidden.has("instance.plugins");

  const projects = facts.projects ? [...facts.projects].sort((a, b) => Number(b.starred) - Number(a.starred)) : null;
  const recent = facts.recentTasks;

  const sections: MenuSection[] = [
    { id: "commander", title: "Above all organizations", column: "pages", entries: commander },
    { id: "actions", title: "Actions", column: "pages", entries: actions },
    { id: "main", title: "Go to", column: "pages", entries: group("main") },
    { id: "work", title: "Work", column: "pages", entries: group("work") },
    { id: "audit", title: "Audit", column: "pages", entries: group("audit") },
    { id: "organization", title: company?.name ?? "Organization", column: "organization", entries: group("organization") },
    { id: "switch", title: "Switch organization", column: "organization", entries: switchEntries },
    { id: "view", title: "View", column: "organization", entries: view },
    { id: "appearance", title: "Classic view appearance", column: "organization", entries: appearance },
    { id: "account", title: "Account and help", column: "organization", entries: account },
    { id: "settings", title: "Settings", column: "settings", entries: group("settings") },
    {
      id: "system-plugins",
      title: "Plugin settings",
      column: "settings",
      loadingRows: showsSystemPlugins && !systemPlugins ? 1 : undefined,
      entries: showsSystemPlugins ? (systemPlugins ?? []).map((plugin) => ({
        key: `system-plugin:${plugin.id}`, label: plugin.label, names: ["plugin", "system plugin settings"], to: `/company/settings/instance/plugins/${plugin.id}`, compact: true,
      })) : [],
    },
    {
      id: "plugin-settings",
      title: "Added by plugins",
      column: "settings",
      entries: (pluginPages ?? []).map((page) => ({
        key: `plugin-page:${page.key}`, label: page.label, names: ["plugin settings"], icon: Puzzle, to: `/company/settings/${page.routePath}`,
      })),
    },
    agentEntries(facts),
    {
      id: "recent",
      title: "Recent tasks",
      column: "work",
      loadingRows: recent ? undefined : LIMITS.recent,
      holdsRoom: true,
      entries: (recent ?? []).map((task) => taskEntry(task, facts.canPin)),
      more: { key: "more:recent", label: "All tasks", names: [], to: "/issues" },
    },
    pinnedSection(facts, pages),
    {
      id: "projects",
      title: "Projects",
      column: "work",
      loadingRows: projects ? undefined : LIMITS.projects,
      entries: (projects ?? []).map((project) => projectEntry(project, facts.canPin)),
      more: { key: "more:projects", label: "All projects", names: [], to: "/projects" },
    },
  ];
  // The pages a company owns mean nothing before there is one; the commander belongs to none.
  if (!company) return sections.filter((section) => ["commander", "account", "view", "appearance", "switch"].includes(section.id));
  return sections;
}

export const SECTION_LIMITS: Partial<Record<SectionId, number>> = { agents: LIMITS.agents, projects: LIMITS.projects, recent: LIMITS.recent };
