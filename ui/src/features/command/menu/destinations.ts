import {
  AudioLines, BrainCircuit, Building2, CircleCheck, Compass, Cpu, Database, DollarSign, Download, FlaskConical, FolderOpen,
  GanttChartSquare, Gauge, GitBranch, History, Inbox, KeyRound, LayoutDashboard, Link2, ListChecks, Mail, MessageCircle,
  MessagesSquare, MonitorCog, Orbit, Package, Play, Puzzle, Radio, Repeat, Search, Shield, SlidersHorizontal, Sparkles,
  Target, Unplug, Upload, UserPlus, UserRoundPen, Users, UsersRound, Wallet, type LucideIcon,
} from "lucide-react";

/** Pages that exist only while the matching experimental setting is on. */
export type DestinationFlag = "records" | "workspaces" | "conferenceRoom" | "responsibilities" | "teams";

export interface Destination {
  id: string;
  label: string;
  /** Company-relative; the router adds the prefix. */
  to: string;
  icon: LucideIcon;
  group: "commander" | "main" | "work" | "organization" | "audit" | "settings";
  /** What else people call it, typed into the menu's filter or said to the assistant. Lower case. */
  names: readonly string[];
  /** Its key in the operator's list of hidden settings. */
  hiddenKey?: string;
  flag?: DestinationFlag;
  /** A hosted instance does not offer it. */
  selfHostedOnly?: boolean;
}

/**
 * Every fixed page of the app, in the order of the menu. The menu shows them
 * and the assistant opens them, so neither knows a page the other does not.
 *
 * Conditions follow the routes in App.tsx, not the classic sidebar: Dashboard
 * and Goals always work, so they are listed even where classic hides the link
 * (Dashboard while Responsibilities is home, Goals until its experimental link
 * is switched on). The Org chart address only leads to Agents, so it is a name
 * of Agents here. The commander stands above every organization, so its page
 * comes first and is offered without one too.
 */
export const DESTINATIONS: readonly Destination[] = [
  {
    id: "commander", group: "commander", label: "Commander", to: "/commander", icon: BrainCircuit,
    names: ["wisp", "ultron", "soul", "your soul", "instructions of ultron", "instructions of wisp", "your instructions", "agents md", "agents.md", "agent.md", "soul.md", "memory.md",
      "memory", "your memory", "earlier conversation", "what was said", "start fresh"],
  },
  { id: "command", group: "main", label: "Command screen", to: "/command", icon: Orbit, names: ["home", "main screen", "home screen"] },
  { id: "responsibilities", group: "main", label: "Responsibilities", to: "/responsibilities", icon: Compass, names: ["responsibility", "areas of responsibility", "home dashboard"], flag: "responsibilities" },
  { id: "chats", group: "main", label: "Chat", to: "/chats", icon: MessageCircle, names: ["chats", "conversations", "messages", "agent chat"] },
  { id: "tasks", group: "main", label: "Tasks", to: "/issues", icon: CircleCheck, names: ["issues", "to dos", "task list", "tickets"] },
  { id: "decisions", group: "main", label: "Inbox", to: "/decisions", icon: Inbox, names: ["decisions", "needs you", "attention", "what needs me", "requests"] },
  { id: "inbox", group: "main", label: "Task updates", to: "/inbox", icon: Mail, names: ["task inbox", "unread", "updates", "my tasks", "mine", "failed runs"] },
  { id: "approvals", group: "main", label: "Approvals", to: "/approvals/pending", icon: ListChecks, names: ["pending approvals", "approval queue", "approve"] },
  { id: "board-chat", group: "main", label: "Conference room", to: "/board-chat", icon: MessagesSquare, names: ["board chat", "meeting room", "conference"], flag: "conferenceRoom" },

  { id: "dashboard", group: "work", label: "Dashboard", to: "/dashboard", icon: LayoutDashboard, names: ["overview", "classic dashboard"] },
  { id: "live", group: "work", label: "Live runs", to: "/dashboard/live", icon: Radio, names: ["live", "running now", "live dashboard", "what is running"] },
  { id: "projects", group: "work", label: "Projects", to: "/projects", icon: FolderOpen, names: ["project list", "all projects"] },
  { id: "goals", group: "work", label: "Goals", to: "/goals", icon: Target, names: ["objectives", "targets"] },
  { id: "routines", group: "work", label: "Routines", to: "/routines", icon: Repeat, names: ["schedules", "scheduled tasks", "automations", "recurring tasks"] },
  { id: "artifacts", group: "work", label: "Artifacts", to: "/artifacts", icon: Package, names: ["files", "documents", "deliverables", "outputs"] },
  { id: "records", group: "work", label: "Databases", to: "/records", icon: Database, names: ["records", "database", "tables"], flag: "records" },
  { id: "workspaces", group: "work", label: "Workspaces", to: "/workspaces", icon: GitBranch, names: ["workspace list", "isolated workspaces", "branches"], flag: "workspaces" },
  { id: "search", group: "work", label: "Search", to: "/search", icon: Search, names: ["find", "search page", "look up"] },

  { id: "agents", group: "organization", label: "Agents", to: "/agents/all", icon: Users, names: ["team", "agent list", "all agents", "org chart", "organization chart", "organisation chart", "org"] },
  { id: "skills", group: "organization", label: "Skills", to: "/skills", icon: Sparkles, names: ["skill library", "skill sources"] },
  { id: "apps", group: "organization", label: "Plugins", to: "/apps", icon: Unplug, names: ["apps", "integrations", "connectors", "connected apps", "connect apps"] },
  { id: "companies", group: "organization", label: "Organizations", to: "/companies", icon: Building2, names: ["organisations", "companies", "all organizations"] },
  { id: "join-requests", group: "organization", label: "Join requests", to: "/inbox/requests", icon: UserPlus, names: ["requests to join", "access requests", "pending members"], hiddenKey: "company.members" },

  { id: "activity", group: "audit", label: "Audit", to: "/activity", icon: History, names: ["activity", "activity log", "audit log"] },
  { id: "runs", group: "audit", label: "Runs", to: "/activity/runs", icon: Play, names: ["agent runs", "run history", "heartbeats"] },
  { id: "costs", group: "audit", label: "Costs", to: "/activity/costs", icon: DollarSign, names: ["spend", "spending", "usage", "money"] },
  { id: "budgets", group: "audit", label: "Budgets", to: "/activity/budgets", icon: Wallet, names: ["budget", "limits", "spending limits"] },
  { id: "timeline", group: "audit", label: "Timeline", to: "/activity/timeline", icon: GanttChartSquare, names: ["history", "gantt"] },
  { id: "commentary", group: "audit", label: "Commentary", to: "/activity/commentary", icon: Gauge, names: ["comments", "agent commentary"] },

  { id: "settings", group: "settings", label: "General", to: "/company/settings", icon: SlidersHorizontal, names: ["settings", "general settings", "organization settings", "organisation settings", "company settings"] },
  { id: "interface", group: "settings", label: "Interface & voice", to: "/company/settings/interface", icon: AudioLines, names: ["interface", "voice settings", "microphone settings", "sound settings", "persona", "voice", "wisp", "ultron"] },
  { id: "profile", group: "settings", label: "Profile", to: "/company/settings/instance/profile", icon: UserRoundPen, names: ["my profile", "account settings", "profile settings"], hiddenKey: "instance.profile" },
  { id: "members", group: "settings", label: "Members", to: "/company/settings/members", icon: Users, names: ["people", "users", "team members", "invites", "invitations"], hiddenKey: "company.members" },
  { id: "teams", group: "settings", label: "Teams", to: "/company/settings/teams", icon: UsersRound, names: ["team list", "groups", "groups of people"], flag: "teams" },
  { id: "secrets", group: "settings", label: "Secrets", to: "/company/settings/secrets", icon: KeyRound, names: ["api keys", "keys", "passwords", "credentials"], hiddenKey: "company.secrets" },
  { id: "environments", group: "settings", label: "Environments", to: "/company/settings/instance/environments", icon: MonitorCog, names: ["environment settings", "sandboxes"], hiddenKey: "instance.environments" },
  { id: "connections", group: "settings", label: "Connections", to: "/company/settings/connections", icon: Link2, names: ["ai connections", "connection settings", "providers", "models"] },
  { id: "access", group: "settings", label: "Access", to: "/company/settings/instance/access", icon: Shield, names: ["permissions", "access settings", "instance access"], hiddenKey: "instance.access" },
  { id: "export", group: "settings", label: "Export", to: "/company/export", icon: Download, names: ["export organization", "export company", "backup"], hiddenKey: "company.export" },
  { id: "import", group: "settings", label: "Import", to: "/company/import", icon: Upload, names: ["import organization", "import company", "restore"], hiddenKey: "company.import", selfHostedOnly: true },
  { id: "experimental", group: "settings", label: "Experimental", to: "/company/settings/instance/experimental", icon: FlaskConical, names: ["experiments", "beta features", "experimental settings", "flags"], hiddenKey: "instance.experimental" },
  { id: "system-plugins", group: "settings", label: "System plugins", to: "/company/settings/instance/plugins", icon: Puzzle, names: ["plugin settings", "plugin manager", "installed plugins"], hiddenKey: "instance.plugins" },
  { id: "adapters", group: "settings", label: "Adapters", to: "/company/settings/instance/adapters", icon: Cpu, names: ["adapter settings", "agent adapters"], hiddenKey: "instance.adapters" },
];

/** What decides whether a destination is offered: the same facts the classic menus and routes use. */
export interface DestinationConditions {
  flags: Partial<Record<DestinationFlag, boolean>>;
  hidden: ReadonlySet<string>;
  hosted: boolean;
}

export function isDestinationAvailable(destination: Destination, { flags, hidden, hosted }: DestinationConditions): boolean {
  if (destination.flag && flags[destination.flag] !== true) return false;
  if (destination.hiddenKey && hidden.has(destination.hiddenKey)) return false;
  if (destination.selfHostedOnly && hosted) return false;
  return true;
}
