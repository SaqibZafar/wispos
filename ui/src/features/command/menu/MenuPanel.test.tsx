// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MenuFacts } from "./menu-entries";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COMPANY = { id: "company-1", name: "Acme", issuePrefix: "ACM" };
const dialogs = vi.hoisted(() => ({ openNewIssue: vi.fn(), openNewAgent: vi.fn(), openNewProject: vi.fn(), openOnboarding: vi.fn(), setTheme: vi.fn() }));
const togglePin = vi.hoisted(() => vi.fn());

const FACTS: MenuFacts & { userId: string; togglePin: typeof togglePin; pinError: string | null; retryPins: (() => void) | null } = {
  commander: { name: "Wisp", unsaved: false }, company: COMPANY, companies: [COMPANY], flags: {}, hidden: new Set(), hiddenLoaded: true, hosted: false, signedIn: true,
  counts: { unreadChats: 0, decisions: 0, inbox: 0, failedRuns: 0, approvals: 0, joinRequests: 0, liveRuns: 0 },
  agents: [], projects: [], recentTasks: [], pins: [], pinnedTasks: [], canPin: true,
  pluginSettingsPages: [], systemPlugins: [], profilePath: "/u/me",
  userId: "user-1", togglePin, pinError: null, retryPins: null,
};

vi.mock("./use-menu-facts", () => ({ useMenuFacts: () => FACTS }));
vi.mock("@/context/CompanyContext", () => ({
  useCompany: () => ({ selectedCompany: COMPANY, companies: [COMPANY], setSelectedCompanyId: vi.fn() }),
}));
vi.mock("@/context/DialogContext", () => ({ useDialogActions: () => dialogs }));
vi.mock("@/context/ThemeContext", () => ({ useTheme: () => ({ preference: "system", setTheme: dialogs.setTheme }) }));
vi.mock("@/hooks/useSignOut", () => ({ useSignOut: () => ({ mutate: vi.fn() }) }));
vi.mock("@/plugins/slots", () => ({ usePluginSlots: () => ({ slots: [] }), PluginSlotMount: () => null }));
vi.mock("@/plugins/launchers", () => ({ usePluginLaunchers: () => ({ launchers: [] }), PluginLauncherButton: () => null }));

const { default: MenuPanel } = await import("./MenuPanel");

let root: Root | null = null;
let container: HTMLDivElement;
let path = "";
const onClose = vi.fn();

function Where() {
  const location = useLocation();
  path = location.pathname + location.search;
  return null;
}

function open(part: "all" | "settings" = "all") {
  act(() => {
    root!.render(
      <MemoryRouter initialEntries={["/ACM/issues"]}>
        <Where />
        <Routes><Route path="/:companyPrefix/*" element={<MenuPanel part={part} initialQuery="" onClose={onClose} />} /></Routes>
      </MemoryRouter>,
    );
  });
}

const field = () => container.querySelector<HTMLInputElement>("input")!;
const entry = (key: string) => container.querySelector<HTMLElement>(`[data-entry="${key}"]`)!;

function type(text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(field(), text);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function press(key: string, target: Element = document.activeElement ?? field()) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  act(() => { target.dispatchEvent(event); });
  return event;
}

describe("MenuPanel", () => {
  beforeEach(() => {
    // jsdom draws nothing; every control counts as shown.
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    HTMLElement.prototype.scrollIntoView = vi.fn();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    onClose.mockReset();
    togglePin.mockReset();
  });
  afterEach(() => {
    act(() => root?.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it("opens with the filter focused and the current page marked", () => {
    open();
    expect(document.activeElement).toBe(field());
    expect(entry("page:tasks").getAttribute("aria-current")).toBe("page");
    expect(entry("page:chats").hasAttribute("aria-current")).toBe(false);
  });

  it("opens on the settings when asked for them", () => {
    open("settings");
    expect(document.activeElement).toBe(entry("page:settings"));
  });

  it("narrows to what is typed, also by other names, and Enter opens the best match", () => {
    open();
    type("issues");
    expect(entry("page:tasks").dataset.best).toBeDefined();
    expect(container.querySelector('[data-entry="page:chats"]')).toBeNull();
    press("Enter", field());
    expect(path).toBe("/ACM/issues");
    expect(onClose).toHaveBeenCalled();
  });

  it("finds the commander's page by what people call it, and the persona only in Interface & voice", () => {
    open();
    expect(container.querySelector('[data-entry^="persona:"]')).toBeNull();
    type("ultron");
    expect(entry("page:commander")).not.toBeNull();
    expect(entry("page:interface")).not.toBeNull();
    type("soul");
    expect(entry("page:commander").dataset.best).toBeDefined();
    press("Enter", field());
    expect(path).toBe("/ACM/commander");
  });

  it("offers the search page when nothing matches", () => {
    open();
    type("zzqx plan");
    expect(container.textContent).toContain("Nothing in the menu matches");
    press("Enter", field());
    expect(path).toBe("/ACM/search?q=zzqx%20plan");
  });

  it("clears the filter on the first Escape and closes on the second", () => {
    open();
    type("exp");
    const first = press("Escape", field());
    expect(field().value).toBe("");
    expect(onClose).not.toHaveBeenCalled();
    expect(first.defaultPrevented).toBe(true);
    press("Escape", field());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("gives way to the palette when its shortcut is pressed inside the menu", () => {
    open();
    const heard = vi.fn();
    document.addEventListener("keydown", heard);
    act(() => { field().dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true })); });
    document.removeEventListener("keydown", heard);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("keeps keys from the page beneath, so holding Space does not start talking", () => {
    open();
    const heard = vi.fn();
    document.addEventListener("keydown", heard);
    press(" ", field());
    press("Escape", field());
    document.removeEventListener("keydown", heard);
    expect(heard).not.toHaveBeenCalled();
    expect(container.querySelector('[role="dialog"]')?.getAttribute("aria-modal")).toBe("true");
  });

  it("moves from the field into the entries, and typing on an entry goes on with the filter", () => {
    open();
    press("ArrowDown", field());
    const first = document.activeElement as HTMLElement;
    expect(first.dataset.entry).toBe("page:commander");
    expect(first.tabIndex).toBe(0);
    press("End");
    expect(document.activeElement).not.toBe(first);
    press("Home");
    expect(document.activeElement).toBe(first);
    press("a");
    expect(document.activeElement).toBe(field());
    expect(field().value).toBe("a");
  });

  it("runs actions and pins from the rows", () => {
    open();
    act(() => entry("action:new-task").click());
    expect(dialogs.openNewIssue).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
    const pin = container.querySelector<HTMLButtonElement>('button[aria-label="Pin Projects"]')!;
    act(() => pin.click());
    expect(togglePin).toHaveBeenCalledWith("/projects");
  });

  it("says when the pins could not be read and reads them again on request", () => {
    const retryPins = vi.fn();
    Object.assign(FACTS, { pinError: "Couldn’t load pinned items.", retryPins });
    try {
      open();
      const alert = container.querySelector('[role="alert"]')!;
      expect(alert.textContent).toContain("Couldn’t load pinned items.");
      act(() => alert.querySelector("button")!.click());
      expect(retryPins).toHaveBeenCalledOnce();
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      Object.assign(FACTS, { pinError: null, retryPins: null });
    }
  });

  it("sets the classic view's appearance and stays open", () => {
    open();
    expect(entry("appearance:system").getAttribute("aria-pressed")).toBe("true");
    act(() => entry("appearance:light").click());
    expect(dialogs.setTheme).toHaveBeenCalledWith("light");
    expect(onClose).not.toHaveBeenCalled();
  });
});
