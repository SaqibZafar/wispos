// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandPalette } from "./CommandPalette";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const COMPANY_ID = "company-1";
const navigate = vi.hoisted(() => vi.fn());

vi.mock("@/api/issues", () => ({
  issuesApi: {
    list: vi.fn().mockResolvedValue([]),
    listCompact: vi.fn().mockResolvedValue([]),
    listLabels: vi.fn().mockResolvedValue([]),
  },
}));
vi.mock("@/api/agents", () => ({
  agentsApi: { list: vi.fn().mockResolvedValue([]) },
}));
vi.mock("@/api/projects", () => ({
  projectsApi: { list: vi.fn().mockResolvedValue([]) },
}));
const commanderState = vi.hoisted(() => ({ unavailable: null as string | null }));
vi.mock("@/api/commander", () => ({
  commanderApi: { state: vi.fn(async () => ({ unavailable: commanderState.unavailable })) },
}));
vi.mock("@/api/auth", () => ({
  authApi: { getSession: vi.fn().mockResolvedValue({ user: { id: "user-1" } }) },
}));
vi.mock("@/api/instanceSettings", () => ({
  instanceSettingsApi: { getExperimental: vi.fn().mockResolvedValue({}) },
}));
vi.mock("@/context/CompanyContext", () => ({
  useCompany: () => ({ selectedCompanyId: COMPANY_ID }),
}));
vi.mock("@/context/DialogContext", () => ({
  useDialogActions: () => ({ openNewIssue: vi.fn(), openNewAgent: vi.fn() }),
}));
vi.mock("@/context/SidebarContext", () => ({
  useSidebar: () => ({ isMobile: false, setSidebarOpen: vi.fn() }),
}));
vi.mock("@/hooks/useCombinedInboxTasksEnabled", () => ({
  useCombinedInboxTasksEnabled: () => ({ enabled: false }),
}));
vi.mock("@/hooks/useResponsibilitiesEnabled", () => ({
  useResponsibilitiesEnabled: () => ({ enabled: false }),
}));
vi.mock("@/lib/router", () => ({
  useNavigate: () => navigate,
  useLocation: () => ({ pathname: "/ACME/issues", search: "", hash: "" }),
}));
vi.mock("@/components/AgentIdentity", () => ({
  AgentIdentity: ({ agent }: { agent: { name: string } }) => <span>{agent.name}</span>,
}));

describe("CommandPalette stable modal height", () => {
  let client: QueryClient;
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    client.clear();
  });

  it("keeps a fixed list height so the modal does not shrink or jump when search results are empty", async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <CommandPalette />
        </QueryClientProvider>,
      );
    });

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
    });

    const list = document.body.querySelector('[data-slot="command-list"]');
    expect(list).not.toBeNull();
    expect(list?.classList.contains("h-(--sz-300px)")).toBe(true);
    expect(list?.classList.contains("max-h-(--sz-60vh)")).toBe(true);
    expect(document.body.querySelector('[data-testid="command-search-all"]')).toBeNull();

    const input = document.body.querySelector<HTMLInputElement>('[data-slot="command-input"]');
    expect(input).not.toBeNull();

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "zzzznonexistentquery");
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(input?.value).toBe("zzzznonexistentquery");
    const searchAll = document.body.querySelector('[data-testid="command-search-all"]');
    expect(searchAll).not.toBeNull();
    expect(searchAll?.textContent).toContain("zzzznonexistentquery");
    const visibleItems = document.body.querySelectorAll('[data-slot="command-item"]');
    expect(visibleItems).toHaveLength(1);
    expect(visibleItems[0]).toBe(searchAll);

    const listAfterSearch = document.body.querySelector('[data-slot="command-list"]');
    expect(listAfterSearch).not.toBeNull();
    expect(listAfterSearch?.classList.contains("h-(--sz-300px)")).toBe(true);
    expect(listAfterSearch?.classList.contains("max-h-(--sz-60vh)")).toBe(true);
  });
});

const commanderItem = () => [...document.body.querySelectorAll<HTMLElement>('[data-slot="command-item"]')].find((element) => element.textContent === "Wisp");

describe("CommandPalette and the commander", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    navigate.mockReset();
    commanderState.unavailable = null;
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  async function openPalette() {
    await act(async () => {
      root.render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><CommandPalette /></QueryClientProvider>);
    });
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
    });
  }
  async function search(typed: string) {
    const input = document.body.querySelector<HTMLInputElement>('[data-slot="command-input"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, typed);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  it("finds the commander's page by the names people give it, under the persona's name", async () => {
    await act(async () => {
      root.render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><CommandPalette /></QueryClientProvider>);
    });
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
    });
    const input = document.body.querySelector<HTMLInputElement>('[data-slot="command-input"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "soul");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const item = [...document.body.querySelectorAll<HTMLElement>('[data-slot="command-item"]')].find((element) => element.textContent === "Wisp");
    expect(item).toBeDefined();
    await act(async () => item!.click());
    expect(navigate).toHaveBeenCalledWith("/commander");
  });

  it.each(["AGENTS.md", "agent.md", "soul.md", "memory.md"])("finds the commander's page by the file name %s", async (typed) => {
    await openPalette();
    await search(typed);
    expect(commanderItem()).toBeDefined();
  });

  it("offers no commander where the installation has none", async () => {
    commanderState.unavailable = "not_local";
    await openPalette();
    await search("soul");
    expect(commanderItem()).toBeUndefined();
  });
});
