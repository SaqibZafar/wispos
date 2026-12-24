// @vitest-environment jsdom
import { act, forwardRef, type AnchorHTMLAttributes } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Company } from "@paperclipai/shared";
import hudCss from "./hud.css?raw";
import { closeCommandMenu } from "../menu/menu-store";
import { DEFAULT_COMMAND_PREFERENCES, getCommandPreferences, updateCommandPreferences } from "../preferences";

const location = { pathname: "/ACM/issues/ACM-3" };
const counts = { chats: 0, inbox: 0 };

vi.mock("@/lib/router", () => ({
  Link: forwardRef<HTMLAnchorElement, AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }>(({ to, ...props }, ref) => <a ref={ref} href={to} {...props} />),
  useLocation: () => location,
  useNavigate: () => vi.fn(),
}));
vi.mock("@/api/companies-query", () => ({ useAccountIdentity: () => ({ userId: "user-1" }) }));
vi.mock("@/context/CompanyContext", () => ({ useCompany: () => ({ companies: [], setSelectedCompanyId: vi.fn(), selectedCompany: null }) }));
vi.mock("@/context/DialogContext", () => ({ useDialogActions: () => ({ openOnboarding: vi.fn() }) }));
vi.mock("@/context/LiveUpdatesProvider", () => ({ useHasCompanyLiveConnection: () => true }));
vi.mock("@/hooks/useCachedUnreadChatCount", () => ({ useCachedUnreadChatCount: () => counts.chats }));
vi.mock("@/hooks/useCoordinatorAttentionCount", () => ({ useCoordinatorAttentionCount: () => counts.inbox }));
vi.mock("@/hooks/useCloudInstance", () => ({ useCloudInstance: () => false }));
vi.mock("@/hooks/useCompanyOrder", () => ({ useCompanyOrder: ({ companies }: { companies: Company[] }) => ({ orderedCompanies: companies }) }));
vi.mock("@/lib/connectivity", () => ({ useConnectivity: () => ({ status: "online" }), useConnectivityStore: () => ({ probeNow: vi.fn() }) }));
vi.mock("@/components/CompanyPatternIcon", () => ({ CompanyPatternIcon: () => <span /> }));
vi.mock("@/components/PaperclipLockup", () => ({ PaperclipLockup: () => <span />, PaperclipMark: () => <span /> }));
vi.mock("./use-core-pulse", () => ({ useCorePulse: () => ({ state: "idle", agents: [] }) }));
// The engine needs WebGL; what counts here is how many cores there are.
vi.mock("../core/CommandCore", () => ({ CommandCore: ({ variant = "full" }: { variant?: string }) => <canvas data-core={variant} /> }));
// Whether it can show depends on the window; here only its place counts.
vi.mock("./FullScreenButton", () => ({ FullScreenButton: () => <button type="button" className="cmd-icon" aria-label="Full screen" /> }));

const { TopBar, isCurrent, pagePath } = await import("./TopBar");

const company = { id: "company-1", name: "Acme", issuePrefix: "ACM", logoUrl: null, status: "active" } as unknown as Company;

let root: Root;
let container: HTMLElement;
const render = (node: React.ReactNode) => act(() => root.render(node));
const menuButton = () => container.querySelector<HTMLButtonElement>("button.cmd-menubutton")!;

beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  updateCommandPreferences(DEFAULT_COMMAND_PREFERENCES);
  location.pathname = "/ACM/issues/ACM-3";
  counts.chats = 0;
  counts.inbox = 0;
});
afterEach(() => {
  act(() => closeCommandMenu());
  act(() => root.unmount());
  container.remove();
});

describe("the menu button", () => {
  it("is labelled and opens the full menu as a dialog, on the command screen and above pages", () => {
    for (const place of ["screen", "page"] as const) {
      render(<TopBar company={company} place={place} />);
      expect(menuButton().textContent).toContain("Menu");
      expect(menuButton().getAttribute("aria-haspopup")).toBe("dialog");
      expect(menuButton().getAttribute("aria-expanded")).toBe("false");
      act(() => menuButton().click());
      expect(menuButton().getAttribute("aria-expanded")).toBe("true");
      act(() => menuButton().click());
      expect(menuButton().getAttribute("aria-expanded")).toBe("false");
    }
  });

  it("is there without an organization too", () => {
    render(<TopBar company={null} place="page" />);
    expect(menuButton()).not.toBeNull();
  });

  it("is never hidden by the bar's styles, at any width", () => {
    const rules = hudCss.replace(/\/\*[\s\S]*?\*\//g, "").match(/[^{}]+\{[^{}]*\}/g) ?? [];
    const hiding = rules.filter((rule) => rule.split("{")[0].includes("cmd-menubutton") && /display:\s*none|visibility:\s*hidden|clip-path/.test(rule));
    expect(hiding).toEqual([]);
  });

  it("the gear opens the same menu at the settings", () => {
    render(<TopBar company={company} place="page" />);
    const gear = container.querySelector<HTMLButtonElement>("button.cmd-top__settings")!;
    expect(gear.getAttribute("aria-label")).toBe("Settings");
    act(() => gear.click());
    expect(gear.getAttribute("aria-expanded")).toBe("true");
    expect(menuButton().getAttribute("aria-expanded")).toBe("true");
  });

  it("without an organization the gear leads straight to this computer's interface and voice settings", () => {
    render(<TopBar company={null} place="page" />);
    expect(container.querySelector("a.cmd-top__settings")?.getAttribute("href")).toBe("/instance/settings/interface");
  });
});

describe("the right end of the bar", () => {
  const end = () => [...container.querySelectorAll(".cmd-top__end > *")].map((item) => item.getAttribute("aria-label"));

  it("holds the connection, full screen, the classic view and the settings, in this order, on every page", () => {
    for (const place of ["screen", "page"] as const) {
      render(<TopBar company={company} place={place} />);
      expect(end()).toEqual(["Live", "Full screen", "Classic view", "Settings"]);
    }
  });

  it("has no persona switch: Wisp or Ultron is chosen in the settings only", () => {
    for (const place of ["screen", "page"] as const) {
      render(<TopBar company={company} place={place} />);
      const names = [...container.querySelectorAll("button")].map((button) => `${button.textContent} ${button.getAttribute("aria-label") ?? ""}`);
      expect(names.filter((name) => /wisp|ultron/i.test(name))).toEqual([]);
      expect(container.querySelector("[aria-pressed]")).toBeNull();
    }
  });

  it("leads to the classic view with an icon only, named for screen readers and with its shortcut in the title", () => {
    render(<TopBar company={company} place="page" />);
    const classic = container.querySelector<HTMLButtonElement>("button[aria-label='Classic view']")!;
    expect(classic.classList.contains("cmd-icon")).toBe(true);
    expect(classic.textContent).toBe("");
    expect(classic.title).toMatch(/^Classic view \(.+K\)$/);
    act(() => classic.click());
    expect(getCommandPreferences().interfaceMode).toBe("classic");
  });
});

describe("the pages in the bar", () => {
  it("marks the page you are on, also inside it", () => {
    render(<TopBar company={company} place="page" />);
    const current = [...container.querySelectorAll(".cmd-nav a[aria-current='page']")].map((link) => link.textContent);
    expect(current).toEqual(["Tasks"]);
  });

  it("leads home to the command screen of this organization, and marks it there", () => {
    location.pathname = "/ACM/command";
    render(<TopBar company={company} place="screen" />);
    const home = container.querySelector<HTMLAnchorElement>(".cmd-nav a[data-home]")!;
    expect(home.getAttribute("href")).toBe("/ACM/command");
    expect(home.getAttribute("aria-label")).toBe("Command screen");
    expect(home.getAttribute("aria-current")).toBe("page");
  });

  it("counts unread chats and what waits in the inbox", () => {
    counts.chats = 2;
    counts.inbox = 5;
    render(<TopBar company={company} place="page" />);
    expect(container.querySelector("a[href='/chats'] .cmd-nav__count")?.getAttribute("aria-label")).toBe("2 unread");
    expect(container.querySelector("a[href='/decisions'] .cmd-nav__count")?.getAttribute("aria-label")).toBe("5 waiting for you");
  });

  it("knows a page by its path without the organization", () => {
    expect(pagePath("/ACM/agents/agent-1/runs", "ACM")).toBe("/agents/agent-1/runs");
    expect(pagePath("/acm/issues", "ACM")).toBe("/issues");
    expect(isCurrent("/agents/agent-1", "/agents/all", ["/agents"])).toBe(true);
    expect(isCurrent("/issues-archive", "/issues")).toBe(false);
  });
});

describe("one core at a time", () => {
  it("the command screen has its own large core, so its bar has the clock and no core", () => {
    render(<TopBar company={company} place="screen" />);
    expect(container.querySelectorAll("canvas")).toHaveLength(0);
    expect(container.querySelector(".cmd-clock")).not.toBeNull();
    expect(container.querySelector(".cmd-barask")).toBeNull();
  });

  it("above a page the bar has one small core, which leads home, and a field to the assistant", () => {
    render(<TopBar company={company} place="page" />);
    expect([...container.querySelectorAll("canvas")].map((core) => core.dataset.core)).toEqual(["mini"]);
    expect(container.querySelector(".cmd-barcore")?.getAttribute("href")).toBe("/ACM/command");
    expect(container.querySelector(".cmd-barask input")?.getAttribute("aria-label")).toBe("Message to Wisp");
    expect(container.querySelector(".cmd-clock")).toBeNull();
  });
});

describe("the entrance", () => {
  const remount = () => {
    act(() => root.unmount());
    root = createRoot(container);
  };

  it("plays when the command view starts, not again on the next page", () => {
    // Leaving for classic ends the view; coming back starts it again.
    render(<TopBar company={company} place="page" />);
    updateCommandPreferences({ interfaceMode: "classic" });
    remount();
    updateCommandPreferences({ interfaceMode: "command" });
    render(<TopBar company={company} place="screen" />);
    expect(container.querySelector(".cmd-top")?.hasAttribute("data-enter")).toBe(true);
    remount();
    render(<TopBar company={company} place="page" />);
    expect(container.querySelector(".cmd-top")?.hasAttribute("data-enter")).toBe(false);
  });
});
