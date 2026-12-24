// @vitest-environment jsdom
import { act, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BreadcrumbBar } from "@/components/BreadcrumbBar";
import { BreadcrumbBar as ProductionBreadcrumbBar } from "@/components/BreadcrumbBar.production";
import { BreadcrumbProvider, useBreadcrumbs, type Breadcrumb } from "@/context/BreadcrumbContext";
import { DEFAULT_COMMAND_PREFERENCES, getCommandPreferences, updateCommandPreferences } from "../preferences";
import ClassicReturn, { resetClassicNote } from "./ClassicReturn";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const shell = vi.hoisted(() => ({ isMobile: false }));

vi.mock("@/context/SidebarContext", () => ({ useSidebar: () => ({ isMobile: shell.isMobile, toggleSidebar: vi.fn() }) }));
vi.mock("@/context/PanelContext", () => ({ usePanel: () => ({ panelVisible: false, togglePanelVisible: vi.fn() }) }));
vi.mock("@/context/CompanyContext", () => ({ useCompany: () => ({ selectedCompanyId: "company-1", selectedCompany: { id: "company-1", issuePrefix: "ACM" } }) }));
vi.mock("@/plugins/slots", () => ({ usePluginSlots: () => ({ slots: [] }), PluginSlotOutlet: () => null }));
vi.mock("@/plugins/launchers", () => ({ usePluginLaunchers: () => ({ launchers: [] }), PluginLauncherOutlet: () => null }));
vi.mock("@/components/coordinator/CoordinatorPresentation", () => ({ useCoordinatorPresentation: () => false }));
vi.mock("@/lib/router", () => ({
  Link: ({ to, children, ...props }: { to: string; children: ReactNode } & React.ComponentProps<"a">) => <a href={to} {...props}>{children}</a>,
}));

let root: Root;
let container: HTMLElement;
const render = (node: ReactNode) => act(() => root.render(<MemoryRouter initialEntries={["/ACM/issues/ACM-3"]}>{node}</MemoryRouter>));
const returnButton = () => container.querySelector<HTMLButtonElement>(".cmd-return__button");
const note = () => container.querySelector(".cmd-return__note");

function Seed({ crumbs, mobileToolbar = null }: { crumbs: Breadcrumb[]; mobileToolbar?: ReactNode }) {
  const { setBreadcrumbs, setMobileToolbar } = useBreadcrumbs();
  useEffect(() => {
    setBreadcrumbs(crumbs);
    setMobileToolbar(mobileToolbar);
  }, [crumbs, mobileToolbar, setBreadcrumbs, setMobileToolbar]);
  return null;
}

let path = "";
function Where() {
  path = useLocation().pathname;
  return null;
}

beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  shell.isMobile = false;
  updateCommandPreferences({ ...DEFAULT_COMMAND_PREFERENCES, interfaceMode: "classic", classicNoteSeen: true });
  act(() => resetClassicNote());
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("the way back from classic", () => {
  it("is named after the chosen persona, with the shortcut in its tooltip", () => {
    render(<ClassicReturn />);
    expect(returnButton()?.textContent).toBe("Jarvis view");
    expect(returnButton()?.title).toBe("Jarvis view (Ctrl+Shift+K)");
    act(() => updateCommandPreferences({ persona: "ultron" }));
    expect(returnButton()?.textContent).toBe("Ultron view");
  });

  it("is not there in the command view, which has its own bar", () => {
    updateCommandPreferences({ interfaceMode: "command" });
    render(<ClassicReturn />);
    expect(returnButton()).toBeNull();
  });

  it("switches to the command view and stays on the same page", () => {
    render(<><ClassicReturn /><Where /></>);
    act(() => returnButton()!.click());
    expect(getCommandPreferences().interfaceMode).toBe("command");
    expect(path).toBe("/ACM/issues/ACM-3");
  });

  it("floats where a page has no toolbar", () => {
    render(<ClassicReturn floating />);
    expect(container.querySelector(".cmd-return")?.hasAttribute("data-floating")).toBe(true);
    expect(returnButton()?.textContent).toBe("Jarvis view");
  });
});

describe("the note on the first visit to classic", () => {
  it("says how to come back, once, and is remembered", () => {
    updateCommandPreferences({ classicNoteSeen: false });
    render(<ClassicReturn />);
    expect(note()?.textContent).toContain("Back to Jarvis: here, or Ctrl+Shift+K");
    expect(returnButton()?.getAttribute("aria-describedby")).toBe(note()?.id);
    expect(getCommandPreferences().classicNoteSeen).toBe(true);

    // Still there on the next page of this visit, until it is closed.
    act(() => root.unmount());
    root = createRoot(container);
    render(<ClassicReturn />);
    expect(note()).not.toBeNull();
    act(() => container.querySelector<HTMLButtonElement>(".cmd-return__note button")!.click());
    expect(note()).toBeNull();

    // Not again, not even after a reload.
    act(() => root.unmount());
    root = createRoot(container);
    render(<ClassicReturn />);
    expect(note()).toBeNull();
  });

  it("goes when the way back is taken by the shortcut or the account menu", () => {
    updateCommandPreferences({ classicNoteSeen: false });
    render(<ClassicReturn />);
    expect(note()).not.toBeNull();
    act(() => updateCommandPreferences({ interfaceMode: "command" }));
    act(() => updateCommandPreferences({ interfaceMode: "classic" }));
    expect(note()).toBeNull();
  });

  it("gives way as soon as the page is used, so it never stays over the page's controls", () => {
    updateCommandPreferences({ classicNoteSeen: false });
    const control = document.body.appendChild(document.createElement("button"));
    render(<ClassicReturn />);
    act(() => { note()!.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
    expect(note()).not.toBeNull();
    act(() => { control.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
    expect(note()).toBeNull();
    control.remove();

    act(() => resetClassicNote());
    act(() => root.unmount());
    root = createRoot(container);
    updateCommandPreferences({ classicNoteSeen: false });
    render(<ClassicReturn />);
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(note()).toBeNull();
  });
});

describe("on every classic toolbar", () => {
  const variants: [string, Breadcrumb[], { taskDetailLayout?: boolean }?][] = [
    ["a page without a title", []],
    ["a page with a title", [{ label: "Tasks" }]],
    ["a trail", [{ label: "Settings", href: "/company/settings" }, { label: "Members" }]],
    ["a single task", [{ label: "Tasks", href: "/issues" }, { label: "Fix the attendance export", identifier: "ACM-3" }], { taskDetailLayout: true }],
  ];

  it.each(variants)("shows it on %s", (_name, crumbs, props = {}) => {
    render(<BreadcrumbProvider><Seed crumbs={crumbs} /><BreadcrumbBar {...props} /></BreadcrumbProvider>);
    expect(returnButton()?.textContent).toBe("Jarvis view");
  });

  it.each(variants)("shows it on %s in the other shell", (_name, crumbs) => {
    render(<BreadcrumbProvider><Seed crumbs={crumbs} /><ProductionBreadcrumbBar /></BreadcrumbProvider>);
    expect(returnButton()?.textContent).toBe("Jarvis view");
  });

  it("shows it on phones, also beside a page's own toolbar", () => {
    shell.isMobile = true;
    render(<BreadcrumbProvider><Seed crumbs={[{ label: "Chat" }]} mobileToolbar={<span>Own toolbar</span>} /><BreadcrumbBar /></BreadcrumbProvider>);
    expect(container.textContent).toContain("Own toolbar");
    expect(returnButton()?.textContent).toBe("Jarvis view");
  });
});
