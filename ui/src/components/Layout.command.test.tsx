// @vitest-environment jsdom

import { act } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect, type ReactNode } from "react";
import { Layout } from "./Layout";
import { Layout as ProductionLayout } from "./Layout.production";
import { queryKeys } from "@/lib/queryKeys";

const shortcuts: { onToggleSidebar?: () => void } = {};
const menu = vi.hoisted(() => ({ toggle: vi.fn(), open: vi.fn() }));

vi.mock("@/features/command/menu/menu-store", () => ({
  toggleCommandMenu: menu.toggle,
  openCommandMenu: menu.open,
}));

vi.mock("@/features/command/frame/FrameTop", () => ({
  default: () => <header data-testid="page-top">Top bar</header>,
}));

const mockSidebarState = {
  sidebarOpen: true,
  setSidebarOpen: vi.fn(),
  toggleSidebar: vi.fn(),
  isMobile: true,
};

const mockUsePluginSlots = vi.fn();
const mockHealthGet = vi.fn();
const mockSidebarMount = vi.fn();
const mockSidebarUnmount = vi.fn();

vi.mock("../api/health", () => ({
  healthApi: {
    get: (...args: unknown[]) => mockHealthGet(...args),
  },
}));

vi.mock("../context/SidebarContext", () => ({
  useSidebar: () => mockSidebarState,
}));

vi.mock("../context/CompanyContext", () => ({
  useCompany: () => ({
    companies: [{ id: "company-1", name: "WispOS", issuePrefix: "PAP", status: "active" }],
    loading: false,
    selectedCompany: { id: "company-1", name: "WispOS", issuePrefix: "PAP", status: "active" },
    selectedCompanyId: "company-1",
    selectionSource: "manual",
    setSelectedCompanyId: vi.fn(),
  }),
}));

vi.mock("../context/DialogContext", () => ({
  useDialogActions: () => ({ openNewIssue: vi.fn(), openOnboarding: vi.fn() }),
}));

vi.mock("../context/PanelContext", () => ({
  usePanel: () => ({
    panelContent: null,
    panelVisible: false,
    panelShowsArtifact: false,
    togglePanelVisible: vi.fn(),
    setPanelVisible: vi.fn(),
  }),
}));

vi.mock("../context/ToastContext", () => ({
  useOptionalToastActions: () => null,
}));

vi.mock("@/context/DesignSandboxContext", () => ({
  useDesignSandbox: () => false,
}));

vi.mock("@/hooks/useCoordinatorWorkspaceEnabled", () => ({
  useCoordinatorWorkspaceEnabled: () => ({ enabled: false, userId: "user-1" }),
}));

vi.mock("@/hooks/useBrowserTimeZoneSync", () => ({
  useBrowserTimeZoneSync: () => {},
}));

vi.mock("../hooks/useStreamlinedUiEnabled", () => ({
  useStreamlinedUiEnabled: () => ({ enabled: true }),
}));

vi.mock("../hooks/useCompanyPageMemory", () => ({
  useCompanyPageMemory: () => {},
}));

vi.mock("../hooks/useKeyboardShortcuts", () => ({
  useKeyboardShortcuts: (handlers: { onToggleSidebar?: () => void }) => {
    shortcuts.onToggleSidebar = handlers.onToggleSidebar;
  },
}));

vi.mock("../hooks/useMobileNavVisibility", () => ({
  useMobileNavVisibility: () => true,
}));

vi.mock("../hooks/useMobileVisualViewport", () => ({
  useMobileVisualViewport: () => ({ current: null }),
}));

vi.mock("../hooks/useAgentChatEnabled", () => ({
  useAgentChatEnabled: () => ({ enabled: true }),
}));

vi.mock("../plugins/slots", () => ({
  PluginSlotMount: () => <div data-testid="plugin-sidebar-slot">Plugin Sidebar</div>,
  resolveRouteSidebarSlot: (slots: Array<{ id: string; displayName: string }>) => slots[0] ?? null,
  usePluginSlots: (...args: unknown[]) => mockUsePluginSlots(...args),
}));

vi.mock("./Sidebar", () => ({
  Sidebar: ({ children }: { children?: ReactNode }) => {
    useEffect(() => {
      mockSidebarMount();
      return () => {
        mockSidebarUnmount();
      };
    }, []);
    return (
      <nav data-testid="global-workspace-sidebar">
        <button type="button">Global Workspace Sidebar</button>
        {children}
      </nav>
    );
  },
}));

vi.mock("./Sidebar.production", () => ({
  Sidebar: () => (
    <nav data-testid="global-workspace-sidebar">
      <button type="button">Global Workspace Sidebar</button>
    </nav>
  ),
}));

vi.mock("./CompanySettingsSidebar.production", () => ({
  CompanySettingsSidebar: () => <div data-testid="settings-sidebar">Settings Sidebar</div>,
}));

vi.mock("./AppsSidebar.production", () => ({
  AppsSidebar: () => <div data-testid="apps-sidebar">Apps Sidebar</div>,
}));

vi.mock("./AppConnectionSidebar.production", () => ({
  AppDetailSidebar: () => <div data-testid="app-detail-sidebar">App Detail Sidebar</div>,
}));

vi.mock("./SidebarShell.production", () => ({
  SidebarShell: ({ children }: { children: React.ReactNode }) => <div data-testid="sidebar-shell">{children}</div>,
}));

vi.mock("./SidebarShell", () => ({
  SidebarShell: ({ children }: { children: React.ReactNode }) => <div data-testid="sidebar-shell">{children}</div>,
}));

vi.mock("./SidebarConnectApps", () => ({ SidebarConnectApps: () => <div data-testid="connect-apps" /> }));

vi.mock("./SecondarySidebar.production", () => ({
  SecondarySidebar: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock("./SidebarAccountMenu.production", () => ({
  SidebarAccountMenu: () => <div data-testid="account-menu" />,
}));

vi.mock("./BreadcrumbBar.production", () => ({
  BreadcrumbBar: () => (
    <div data-testid="breadcrumb-bar">
      <button type="button" aria-label="Open sidebar">Open sidebar</button>
    </div>
  ),
}));

vi.mock("./AgentContextualSidebar", () => ({
  AgentContextualSidebar: ({ agentRef }: { agentRef: string }) => (
    <div data-testid="agent-contextual-sidebar">Agent Sidebar: {agentRef}</div>
  ),
  AgentContextualMobileNav: ({ agentRef }: { agentRef: string }) => (
    <nav data-testid="agent-contextual-mobile-nav">Agent Mobile Tabs: {agentRef}</nav>
  ),
}));

vi.mock("./CompanySettingsSidebar", () => ({
  CompanySettingsSidebar: () => <div data-testid="settings-sidebar">Settings Sidebar</div>,
}));

vi.mock("./access/CompanySettingsNav", () => ({
  CompanySettingsNav: () => <div data-testid="settings-mobile-nav">Settings Mobile Nav</div>,
}));

vi.mock("./AppsSidebar", () => ({
  AppsSidebar: () => <div data-testid="apps-sidebar">Apps Sidebar</div>,
  AppsMobileNav: () => <div data-testid="apps-mobile-nav">Apps Mobile Nav</div>,
  appsRouteHasMobileNav: (pathname: string, hasDeveloperTabs: boolean) => {
    if (pathname.replace(/\/+$/, "").endsWith("/apps/chat/connect")) return false;
    if (/\/apps\/chat\/([^/]+)(?:\/(?:settings|access|conversations|activity)|\/reviews(?:\/[^/]+)?)?\/?$/.test(pathname)) {
      return true;
    }
    return hasDeveloperTabs;
  },
  useAppsDeveloperTabs: () => [],
}));

vi.mock("./AppConnectionSidebar", () => ({
  AppDetailSidebar: () => <div data-testid="app-detail-sidebar">App Detail Sidebar</div>,
  AppDetailMobileNav: () => <div data-testid="app-detail-mobile-nav">App Detail Mobile Nav</div>,
}));

vi.mock("./AgentConversationsSidebar", () => ({
  AgentConversationsSidebar: ({ mobileSwitcher }: { mobileSwitcher?: boolean }) => (
    <div data-testid={mobileSwitcher ? "agent-chat-mobile-switcher" : "agent-chat-sidebar"}>
      {mobileSwitcher ? "Chat Switcher" : "Chat Sidebar"}
    </div>
  ),
}));

vi.mock("./MobileBottomNav", () => ({
  MobileBottomNav: ({ visible }: { visible: boolean }) => (
    <nav data-testid="mobile-bottom-nav" data-visible={String(visible)}>
      Bottom Nav
    </nav>
  ),
}));

vi.mock("./BreadcrumbBar", () => ({
  BreadcrumbBar: () => (
    <div data-testid="breadcrumb-bar">
      <button type="button" aria-label="Open sidebar">Open sidebar</button>
    </div>
  ),
}));

vi.mock("./PropertiesPanel", () => ({ PropertiesPanel: () => null }));
vi.mock("./CommandPalette", () => ({ CommandPalette: () => null }));
vi.mock("./KeyboardShortcutsCheatsheet", () => ({ KeyboardShortcutsCheatsheet: () => null }));
vi.mock("./ToastViewport", () => ({ ToastViewport: () => null }));
vi.mock("./AnnouncementWell", () => ({ AnnouncementWell: () => null }));
vi.mock("./PluginAppShellOverlays", () => ({ PluginAppShellOverlays: () => null }));
vi.mock("./WorktreeBanner", () => ({ WorktreeBanner: () => null }));
vi.mock("./DevRestartBanner", () => ({ DevRestartBanner: () => null }));
vi.mock("./StandaloneBrowserControls", () => ({ StandaloneBrowserControls: () => null }));
vi.mock("./SidebarAccountMenu", () => ({ SidebarAccountMenu: () => <div data-testid="account-menu" /> }));
vi.mock("./BoardDialogs", () => ({ BoardDialogs: () => null }));

type LayoutComponent = typeof Layout | typeof ProductionLayout;

describe.each([
  ["Layout", Layout],
  ["Layout.production", ProductionLayout],
] as Array<[string, LayoutComponent]>)("%s in the command view", (_name, Shell) => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    document.documentElement.dataset.command = "jarvis";
    mockSidebarState.sidebarOpen = true;
    mockSidebarState.isMobile = false;
    mockUsePluginSlots.mockReturnValue({ slots: [] });
    mockHealthGet.mockResolvedValue({ status: "ok", deploymentMode: "local_trusted" });
  });

  afterEach(() => {
    flushSync(() => root?.unmount());
    root = null;
    container.remove();
    delete document.documentElement.dataset.command;
    delete shortcuts.onToggleSidebar;
    vi.clearAllMocks();
  });

  async function renderAt(path: string) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(queryKeys.health, { status: "ok", deploymentMode: "local_trusted" });
    if (!root) root = createRoot(container);
    await act(async () => {
      root!.render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route path="/:companyPrefix" element={<Shell />}>
                <Route path="issues" element={<div>Tasks Page</div>} />
                <Route path="company/settings" element={<div>Settings Page</div>} />
              </Route>
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    // The bar and the side column are lazy chunks; a busy worker takes a while to transform them.
    await vi.waitFor(() => expect(container.querySelector('[data-testid="page-top"]')).not.toBeNull(), { timeout: 10_000 });
  }

  it("puts the top bar above the page instead of the primary sidebar", async () => {
    await renderAt("/PAP/issues");

    const top = container.querySelector('[data-slot="command-page-top"]');
    expect(top?.querySelector('[data-testid="page-top"]')).not.toBeNull();
    const row = container.querySelector(".app-main-row");
    expect(Boolean(top!.compareDocumentPosition(row!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(container.querySelector("[data-command-frame]")).not.toBeNull();
    expect(container.querySelector('[data-testid="sidebar-shell"]')).toBeNull();
    expect(container.querySelector('[data-testid="global-workspace-sidebar"]')).toBeNull();
    expect(container.querySelector('[data-testid="account-menu"]')).toBeNull();
    expect(container.querySelector("[data-dock-slot]")).toBeNull();
    expect(container.querySelector('[data-slot="command-side-column"]')).toBeNull();
    expect(container.textContent).toContain("Tasks Page");
  });

  it("keeps the page's own side column, which can be folded and shown again", async () => {
    await renderAt("/PAP/company/settings");

    await vi.waitFor(() => {
      expect(container.querySelector('[data-slot="command-side-column"] [data-testid="settings-sidebar"]')).not.toBeNull();
    }, { timeout: 10_000 });
    expect(container.querySelector('[data-testid="global-workspace-sidebar"]')).toBeNull();
    // Read again after each press: under load a late chunk can redraw the column.
    const column = () => container.querySelector('[data-slot="command-side-column"]')!;

    const hide = column().querySelector<HTMLButtonElement>('button[aria-label="Hide Settings"]');
    expect(hide?.getAttribute("aria-expanded")).toBe("true");
    await act(async () => hide!.click());
    await vi.waitFor(() => expect(column().hasAttribute("data-folded")).toBe(true));
    const show = column().querySelector<HTMLButtonElement>('button[aria-label="Show Settings"]');
    expect(show?.getAttribute("aria-expanded")).toBe("false");
    await act(async () => show!.click());
    await vi.waitFor(() => expect(column().hasAttribute("data-folded")).toBe(false));
  });

  it("opens the command menu with the sidebar shortcut", async () => {
    await renderAt("/PAP/issues");

    await act(async () => {
      shortcuts.onToggleSidebar?.();
    });
    expect(menu.toggle).toHaveBeenCalledTimes(1);
    expect(mockSidebarState.toggleSidebar).not.toHaveBeenCalled();
  });

  it("opens the command menu instead of the drawer on phones, under the same top bar", async () => {
    mockSidebarState.isMobile = true;
    mockSidebarState.sidebarOpen = true;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(queryKeys.health, { status: "ok", deploymentMode: "local_trusted" });
    root = createRoot(container);
    await act(async () => {
      root!.render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={["/PAP/issues"]}>
            <Routes>
              <Route path="/:companyPrefix" element={<Shell />}>
                <Route path="issues" element={<div>Tasks Page</div>} />
              </Route>
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });

    expect(mockSidebarState.setSidebarOpen).toHaveBeenCalledWith(false);
    await vi.waitFor(() => expect(menu.open).toHaveBeenCalled(), { timeout: 10_000 });
    expect(container.querySelector('[data-mobile-drawer="true"]')).toBeNull();
    expect(container.querySelector('[data-slot="mobile-drawer-backdrop"]')).toBeNull();
    expect(container.querySelector('[data-testid="mobile-bottom-nav"]')).not.toBeNull();
    // The bar holds the Menu button and the core on phones too; the page's own column stays inline.
    await vi.waitFor(() => expect(container.querySelector('[data-slot="command-page-top"] [data-testid="page-top"]')).not.toBeNull(), { timeout: 10_000 });
    expect(container.querySelector('[data-slot="command-side-column"]')).toBeNull();
  });
});

describe("Layout in the classic view", () => {
  it("keeps the sidebar and its shortcut, without the command frame", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    mockSidebarState.isMobile = false;
    mockSidebarState.sidebarOpen = true;
    mockUsePluginSlots.mockReturnValue({ slots: [] });
    mockHealthGet.mockResolvedValue({ status: "ok", deploymentMode: "local_trusted" });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(queryKeys.health, { status: "ok", deploymentMode: "local_trusted" });
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={["/PAP/issues"]}>
            <Routes>
              <Route path="/:companyPrefix" element={<Layout />}>
                <Route path="issues" element={<div>Tasks Page</div>} />
              </Route>
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });

    expect(container.querySelector('[data-testid="sidebar-shell"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="global-workspace-sidebar"]')).not.toBeNull();
    expect(container.querySelector("[data-command-frame]")).toBeNull();
    expect(container.querySelector('[data-slot="command-page-top"]')).toBeNull();
    shortcuts.onToggleSidebar?.();
    expect(mockSidebarState.toggleSidebar).toHaveBeenCalledTimes(1);
    expect(menu.toggle).not.toHaveBeenCalled();

    flushSync(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });
});
