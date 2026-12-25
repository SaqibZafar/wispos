// @vitest-environment jsdom

/**
 * "All options are available": renders the classic menus for several states of
 * the app, collects every link and button they offer, and fails when the menu
 * of the command view lacks one. A new link or button in a classic menu (after
 * a merge from the parent project, say) fails here until the menu has it too,
 * or it is added to EXCEPTIONS with the reason.
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent, Project } from "@paperclipai/shared";
import { TooltipProvider } from "@/components/ui/tooltip";
import { queryKeys } from "@/lib/queryKeys";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COMPANY_ID = "company-1";
const USER_ID = "user-1";

interface Scenario {
  name: string;
  coordinator: boolean;
  hosted: boolean;
  hidden: string[];
  deploymentMode: "authenticated" | "local_trusted";
  experimental: Record<string, boolean>;
  plugins: boolean;
  joinRequests: number;
}

const state = vi.hoisted(() => ({ scenario: null as unknown as Scenario }));

const agent = (id: string, name: string, status: Agent["status"] = "idle") => ({
  id, companyId: COMPANY_ID, name, urlKey: name.toLowerCase(), role: "engineer", title: "Engineer", icon: null, status,
  reportsTo: null, capabilities: null, adapterType: "claude_local", adapterConfig: {}, runtimeConfig: {}, budgetMonthlyCents: 0,
  spentMonthlyCents: 0, pauseReason: null, pausedAt: null, permissions: { canCreateAgents: false }, lastHeartbeatAt: null,
  metadata: null, createdAt: new Date(1_000), updatedAt: new Date(1_000),
}) as unknown as Agent;

const AGENTS = [agent("agent-codie", "Codie"), agent("agent-mayer", "Mayer", "paused"), agent("agent-speko", "Speko")];
const PROJECTS = [
  { id: "proj-alpha", companyId: COMPANY_ID, urlKey: "alpha", name: "Alpha Project", status: "in_progress", archivedAt: null, visibility: "company", color: null, icon: null, createdAt: new Date(1), updatedAt: new Date(1) },
  { id: "proj-beta", companyId: COMPANY_ID, urlKey: "beta", name: "Beta Project", status: "planned", archivedAt: null, visibility: "company", color: null, icon: null, createdAt: new Date(1), updatedAt: new Date(1) },
] as unknown as Project[];
const RECENT = [
  { id: "11111111-1111-4111-8111-111111111111", companyId: COMPANY_ID, title: "Set up hourly follow-ups", identifier: "PAP-101", status: "in_progress", recordedAt: 6_000 },
  { id: "22222222-2222-4222-8222-222222222222", companyId: COMPANY_ID, title: "Fix failed tests", identifier: "PAP-102", status: "done", recordedAt: 2_000 },
];
const COMPANIES = [
  { id: COMPANY_ID, name: "Paperclip", issuePrefix: "PAP", status: "active", logoUrl: null },
  { id: "company-2", name: "Second Org", issuePrefix: "SEC", status: "active", logoUrl: null },
];
const SYSTEM_PLUGINS = [
  { id: "plugin-github", packageName: "@acme/github", manifestJson: { displayName: "GitHub sync" } },
  { id: "plugin-e2b", packageName: "@acme/e2b", manifestJson: { displayName: "E2B", environmentDrivers: [{ kind: "sandbox_provider" }] } },
];
const SLOT = (type: string, id: string, displayName: string, routePath?: string) => ({
  type, id, displayName, routePath, pluginId: `plugin-${id}`, pluginKey: `acme.${id}`, pluginDisplayName: "Acme", pluginVersion: "1.0.0", exportName: id,
});
const PLUGIN_SLOTS = [
  SLOT("sidebar", "board", "Acme board"),
  SLOT("sidebarPanel", "status", "Acme status"),
  SLOT("companySettingsPage", "billing", "Acme billing", "acme-billing"),
  SLOT("sidebarAccountMenuAction", "upgrade", "Upgrade plan"),
  SLOT("sidebarFooterAction", "help", "Acme help"),
];
const LAUNCHERS = [{ id: "launch", displayName: "Open Acme console", placementZone: "sidebar", pluginId: "plugin-launch", pluginKey: "acme.launch", pluginDisplayName: "Acme", pluginVersion: "1", uiEntryFile: "x.js" }];

// ------------------------------------------------------------------ the app around the menus

vi.mock("@/context/CompanyContext", () => {
  const value = () => ({
    companies: COMPANIES, selectedCompanyId: COMPANY_ID, selectedCompany: COMPANIES[0], setSelectedCompanyId: vi.fn(),
    loading: false, companyListUnavailable: false, retryCompanies: vi.fn(),
  });
  return { useCompany: value, useOptionalCompany: value };
});
vi.mock("@/context/DialogContext", () => {
  const actions = { openNewIssue: vi.fn(), openNewAgent: vi.fn(), openNewProject: vi.fn(), openOnboarding: vi.fn(), openNewGoal: vi.fn() };
  return { useDialogActions: () => actions, useDialogState: () => ({ onboardingOpen: false, onboardingRouteDismissed: false }) };
});
vi.mock("@/context/SidebarContext", () => ({ useSidebar: () => ({ isMobile: false, sidebarOpen: true, setSidebarOpen: vi.fn() }) }));
vi.mock("@/context/ToastContext", () => ({ useToastActions: () => ({ pushToast: vi.fn() }), useOptionalToastActions: () => null }));
vi.mock("@/hooks/useCloudInstance", () => ({
  useCloudInstance: () => (state.scenario.hosted ? { stackSlug: "acme" } : null),
  useCloudInstanceStatus: () => ({ cloud: state.scenario.hosted ? { stackSlug: "acme" } : null, isReady: true, isError: false }),
}));
vi.mock("@/hooks/useHiddenSettings", () => ({ useHiddenSettings: () => ({ hidden: new Set(state.scenario.hidden), loaded: true }) }));
vi.mock("@/hooks/useCompanyInviteAccess", () => ({ useCanInviteCompanyMembers: (enabled = true) => enabled }));
vi.mock("@/hooks/useSignOut", () => ({ useSignOut: () => ({ mutate: vi.fn(), isPending: false }) }));
vi.mock("@/hooks/useCoordinatorWorkspaceEnabled", () => ({
  useCoordinatorWorkspaceEnabled: () => ({ enabled: state.scenario.coordinator, loaded: true, userId: USER_ID, error: null }),
}));
vi.mock("@/hooks/useResponsibilitiesEnabled", () => ({
  useResponsibilitiesEnabled: () => ({ enabled: state.scenario.experimental.enableResponsibilities === true, loaded: true, error: null, retry: () => {} }),
}));
vi.mock("@/hooks/useCombinedInboxTasksEnabled", () => ({
  useCombinedInboxTasksEnabled: () => ({ enabled: state.scenario.experimental.enableCombinedInboxTasks === true, loaded: true }),
}));
vi.mock("@/hooks/useCoordinatorAttentionCount", () => ({ useCoordinatorAttentionCount: () => 2 }));
vi.mock("@/hooks/useInboxBadge", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useInboxBadge: () => ({ inbox: 3, approvals: 1, failedRuns: 0, joinRequests: state.scenario.joinRequests, mineIssues: 0, alerts: 0 }),
}));
vi.mock("@/hooks/useCachedUnreadChatCount", () => ({ useCachedUnreadChatCount: () => 1 }));
vi.mock("@/hooks/useAgentChatNavigation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAgentChatNavigation: () => ({
    companyId: COMPANY_ID, userId: USER_ID, enabled: true, loaded: true,
    agents: { data: AGENTS }, chats: { data: [{ id: "chat-codie", conversationAgentId: "agent-codie", isUnreadForMe: true, updatedAt: new Date(5_000) }] },
    session: { isSuccess: true, data: { user: { id: USER_ID, name: "Ada Lovelace" } } },
  }),
}));
vi.mock("@/hooks/useCompanyLiveRunsQuery", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useCompanyLiveRunsQuery: () => ({ data: [] }),
}));
vi.mock("@/hooks/useSharedPolling", () => ({
  useSharedPollingQuery: () => ({ enabled: false, refetchInterval: false }),
  usePublishSharedQueryData: () => {},
}));
vi.mock("@/hooks/useResourceMemberships", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useResourceMemberships: () => ({
    isSuccess: true,
    data: {
      projectMemberships: {}, agentMemberships: {}, starredProjectIds: ["proj-alpha"], starredAgentIds: [], starredDocumentIds: [],
      projectStarredAt: {}, agentStarredAt: {}, documentStarredAt: {}, updatedAt: null,
    },
  }),
  useResourceMembershipMutation: () => ({ mutate: vi.fn(), isPending: false, variables: undefined }),
}));
vi.mock("@/hooks/useRecentTasks", () => ({
  useRecentTasks: () => ({ entries: RECENT, pinnedTasks: [], hasMore: false, loadMore: vi.fn(), storageKey: "recent" }),
}));
vi.mock("@/hooks/useRecentTaskOpenWarmup", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useRecentTaskOpenWarmup: () => {},
}));
vi.mock("@/hooks/useInboxMineIssues", () => ({ useInboxMinePrefetchHandlers: () => ({}) }));
vi.mock("@/hooks/useIssueNavigationPrefetch", () => ({ useIssueNavigationPrefetch: () => ({}) }));
// Classic draws its Appearance submenu behind this button; its three choices are the menu's appearance entries.
vi.mock("@/components/ThemeToggle", () => ({ ThemeToggle: () => <button type="button">Appearance</button> }));
vi.mock("@/context/ThemeContext", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ theme: "dark", preference: "system", setTheme: vi.fn(), toggleTheme: vi.fn() }),
}));
vi.mock("@/components/SidebarServerInfo", () => ({ SidebarServerInfo: () => null }));
vi.mock("@/components/PluginOrganizationSwitcher", () => ({ PluginOrganizationSwitcher: ({ children }: { children: ReactNode }) => children }));

// Plugins draw what they like; here every slot is a link to its own page, so both menus can be compared.
vi.mock("@/plugins/slots", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/plugins/slots")>();
  const slots = (filters: { slotTypes: string[] }) => ({
    slots: state.scenario.plugins ? PLUGIN_SLOTS.filter((slot) => filters.slotTypes.includes(slot.type)) : [],
    isLoading: false, errorMessage: null, retry: () => {},
  });
  const Mount = ({ slot }: { slot: { pluginKey: string; id: string; displayName: string } }) => <a href={`/plugin-slot/${slot.pluginKey}/${slot.id}`}>{slot.displayName}</a>;
  return {
    ...actual,
    usePluginSlots: slots,
    PluginSlotMount: Mount,
    PluginSlotOutlet: ({ slotTypes }: { slotTypes: string[] }) => <>{slots({ slotTypes }).slots.map((slot) => <Mount key={slot.id} slot={slot} />)}</>,
  };
});
vi.mock("@/plugins/launchers", () => {
  const launchers = () => ({ launchers: state.scenario.plugins ? LAUNCHERS : [], contributionsByPluginId: new Map(LAUNCHERS.map((launcher) => [launcher.pluginId, {}])), isLoading: false, errorMessage: null });
  const Trigger = ({ launcher }: { launcher: { displayName: string } }) => <button type="button">{launcher.displayName}</button>;
  return {
    usePluginLaunchers: launchers,
    usePluginLauncherRuntime: () => ({ activateLauncher: vi.fn() }),
    PluginLauncherOutlet: () => <>{launchers().launchers.map((launcher) => <Trigger key={launcher.id} launcher={launcher} />)}</>,
    PluginLauncherButton: Trigger,
  };
});

// Imported after the mocks.
const { Sidebar } = await import("@/components/Sidebar");
const { CoordinatorSidebar } = await import("@/components/CoordinatorSidebar");
const { CompanySettingsSidebar } = await import("@/components/CompanySettingsSidebar");
const { SidebarAccountMenu } = await import("@/components/SidebarAccountMenu");
const { SidebarCompanyMenu } = await import("@/components/SidebarCompanyMenu");
const { SidebarConnectApps } = await import("@/components/SidebarConnectApps");
const { SidebarProjects } = await import("@/components/SidebarProjects");
const { MobileBottomNav } = await import("@/components/MobileBottomNav");
const { default: MenuPanel } = await import("./MenuPanel");

// ------------------------------------------------------------------ what counts as the same

/** Addresses that lead to the same page. */
const SAME_PAGE: Record<string, string> = {
  "/agents": "/agents/all",
  "/org": "/agents/all",
  "/timeline": "/activity/timeline",
  "/costs": "/activity/costs",
  "/settings": "/company/settings",
};

/** Classic buttons and the menu entry that does the same. */
const SAME_ACTION: [RegExp, string][] = [
  [/^new task$/i, "action:new-task"],
  [/^global search$/i, "action:search"],
  [/^new agent$/i, "action:new-agent"],
  [/^new project$/i, "action:new-project"],
  [/^create organization$/i, "action:new-organization"],
  [/^sign out$/i, "action:sign-out"],
  [/^classic view$/i, "action:classic"],
  [/^appearance$/i, "appearance:system"],
];

/** Classic controls named differently in the menu. */
const SAME_NAME: Record<string, string> = {
  // The classic page list calls the General settings page "Settings".
  "Pin Settings": "Pin General",
  "Unpin Settings": "Unpin General",
};

/** Classic controls the menu does not repeat, and why. */
const EXCEPTIONS: [RegExp, string][] = [
  [/^Open account menu$|switcher$|^More workspace pages$/, "Opens a classic submenu; its contents are checked here, opened."],
  [/^(Collapse|Expand) /, "Folds a section of the classic sidebar; the menu shows every section at once."],
  [/section actions$/, "Holds Browse (a link the menu has) and the sort order of the classic sidebar list."],
  [/^Open actions for |^More actions for /, "Per-row actions (star, edit, pause or resume, leave, rename, archive) are on the agent, project and task pages the menu opens."],
  [/^Edit$|^Done$/, "Reorders organizations in the classic switcher; the menu lists them in that saved order."],
  [/^Show more$/, "Loads more recent tasks; the menu's filter searches all of them and All tasks opens the full list."],
  [/^(Star|Unstar|Remove .* from starred)/, "Starring is a per-row action on the agent and project pages."],
  [/^Reorder |^Drag /, "Drag order of pinned entries is kept from the classic sidebar."],
];

const clean = (href: string) => {
  if (/^https?:/.test(href)) return href;
  const path = href.replace(/^\/PAP(?=\/|$)/, "") || "/";
  return SAME_PAGE[path] ?? path;
};
const nameOf = (element: Element) => (element.getAttribute("aria-label") || element.textContent || "").replace(/\s+/g, " ").trim();

function collect(root: ParentNode) {
  const links = new Set(Array.from(root.querySelectorAll("a[href]")).map((a) => clean(a.getAttribute("href")!)));
  const buttons = Array.from(root.querySelectorAll("button")).map(nameOf).filter(Boolean);
  return { links, buttons };
}

// ------------------------------------------------------------------ drawing

let roots: Root[] = [];

function client(scenario: Scenario) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } } });
  queryClient.setQueryData(queryKeys.instance.experimentalSettings, scenario.experimental);
  queryClient.setQueryData(queryKeys.auth.session, { user: { id: USER_ID, name: "Ada Lovelace", email: "ada@example.com" }, session: { userId: USER_ID } });
  queryClient.setQueryData(queryKeys.health, { status: "ok", deploymentMode: scenario.deploymentMode, hiddenSettings: scenario.hidden });
  queryClient.setQueryData(queryKeys.agents.list(COMPANY_ID), AGENTS);
  queryClient.setQueryData(queryKeys.projects.list(COMPANY_ID, { includeArchived: true }), PROJECTS);
  queryClient.setQueryData(queryKeys.plugins.all, scenario.plugins ? SYSTEM_PLUGINS : []);
  // Pins are kept on the server; before the first one is saved the list there is null.
  queryClient.setQueryData(queryKeys.sidebarPreferences.pinnedNavigation(COMPANY_ID, USER_ID), { pins: null, updatedAt: null });
  queryClient.setQueryData(queryKeys.access.currentBoardAccess, { source: "local_implicit", isInstanceAdmin: true, memberships: [] });
  return queryClient;
}

function draw(queryClient: QueryClient, element: ReactNode): HTMLElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <MemoryRouter initialEntries={["/PAP/issues"]}>
            <Routes><Route path="/:companyPrefix/*" element={element} /></Routes>
          </MemoryRouter>
        </TooltipProvider>
      </QueryClientProvider>,
    );
  });
  return container;
}

async function settle() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

async function classicOffer(scenario: Scenario) {
  const queryClient = client(scenario);
  draw(queryClient, scenario.coordinator ? <CoordinatorSidebar /> : <Sidebar />);
  draw(queryClient, <SidebarProjects />);
  draw(queryClient, <CompanySettingsSidebar />);
  draw(queryClient, <SidebarConnectApps />);
  draw(queryClient, <MobileBottomNav visible />);
  draw(queryClient, <SidebarAccountMenu deploymentMode={scenario.deploymentMode} open onOpenChange={() => {}} />);
  draw(queryClient, <SidebarCompanyMenu open onOpenChange={() => {}} />);
  await settle();
  // The coordinator's More list is a flyout: open it so its pages are counted.
  const more = document.querySelector<HTMLButtonElement>('button[aria-label="More workspace pages"]');
  if (more) await act(async () => { more.click(); });
  await settle();
  const offer = collect(document.body);
  cleanup();
  return offer;
}

async function menuOffer(scenario: Scenario) {
  draw(client(scenario), <MenuPanel part="all" initialQuery="" onClose={() => {}} />);
  await settle();
  const panel = document.querySelector(".cmd-menu-panel")!;
  const offer = {
    ...collect(panel),
    entries: new Set(Array.from(panel.querySelectorAll("[data-entry]")).map((element) => element.getAttribute("data-entry")!)),
  };
  cleanup();
  return offer;
}

function cleanup() {
  act(() => { for (const root of roots) root.unmount(); });
  roots = [];
  document.body.innerHTML = "";
}

const BASE: Scenario = {
  name: "", coordinator: true, hosted: false, hidden: [], deploymentMode: "authenticated", experimental: {}, plugins: false, joinRequests: 0,
};

const SCENARIOS: Scenario[] = [
  { ...BASE, name: "coordinator, self-hosted, no experiments" },
  {
    ...BASE, name: "classic sidebar, every experiment, plugins, join requests", coordinator: false, plugins: true, joinRequests: 2,
    experimental: { enableRecords: true, enableIsolatedWorkspaces: true, enableConferenceRoomChat: true, enableResponsibilities: true, enableGoalsSidebarLink: true, enableTeams: true },
  },
  {
    ...BASE, name: "hosted, hidden settings, local board", coordinator: false, hosted: true, deploymentMode: "local_trusted",
    hidden: ["instance.plugins", "company.members", "company.export", "instance.experimental", "instance.access", "company.secrets"],
  },
  {
    ...BASE, name: "coordinator, responsibilities home, invites hidden, plugins", plugins: true, hidden: ["company.invites"],
    experimental: { enableResponsibilities: true, enableCombinedInboxTasks: true, enableRecords: true },
  },
];

describe("the command view's menu offers everything the classic menus do", () => {
  beforeEach(() => {
    localStorage.clear();
    // Nothing here may reach a server: reads that are not seeded wait forever.
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it.each(SCENARIOS)("$name", async (scenario) => {
    state.scenario = scenario;
    const classic = await classicOffer(scenario);
    const menu = await menuOffer(scenario);

    const missingLinks = [...classic.links].filter((href) => !menu.links.has(href));
    const missingButtons = classic.buttons.filter((name) => {
      if (EXCEPTIONS.some(([pattern]) => pattern.test(name))) return false;
      // Without accounts there is nothing to leave: classic's button gets a 404 there.
      if (scenario.deploymentMode === "local_trusted" && /^sign out$/i.test(name)) return false;
      const action = SAME_ACTION.find(([pattern]) => pattern.test(name));
      if (action) return !menu.entries.has(action[1]);
      // Pins and plugin launchers: the menu has a control of the same name.
      return !menu.buttons.includes(SAME_NAME[name] ?? name);
    });

    expect({ missingLinks, missingButtons }).toEqual({ missingLinks: [], missingButtons: [] });
  });

  it.each(SCENARIOS)("offers Sign out only where people have accounts: $name", async (scenario) => {
    state.scenario = scenario;
    const { entries } = await menuOffer(scenario);
    expect(entries.has("action:sign-out")).toBe(scenario.deploymentMode === "authenticated");
  });

  it("checks real menus: the classic side offers pages, actions and plugin parts in the richest state", async () => {
    state.scenario = SCENARIOS[1]!;
    const classic = await classicOffer(SCENARIOS[1]!);
    for (const href of ["/issues", "/company/settings/instance/plugins/plugin-github", "/company/settings/acme-billing", "/plugin-slot/acme.board/board", "/agents/codie"]) {
      expect(classic.links).toContain(href);
    }
    expect(classic.buttons).toContain("Open Acme console");
  });
});
