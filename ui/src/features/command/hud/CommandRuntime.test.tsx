// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DialogProvider, useDialog } from "@/context/DialogContext";
import { ToastProvider, useToastState } from "@/context/ToastContext";
import { useLocation } from "@/lib/router";
import type { WisposDesktopBridge } from "../contract";
import { DEFAULT_COMMAND_PREFERENCES, getCommandPreferences, updateCommandPreferences } from "../preferences";
import { resetClassicNote } from "./ClassicReturn";
import { CommandRuntime } from "./CommandRuntime";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = vi.hoisted(() => ({ companies: [{ id: "company-1", issuePrefix: "ACM" }] as { id: string; issuePrefix: string }[] }));
vi.mock("@/context/CompanyContext", () => ({ useCompany: () => ({ companies: session.companies, loading: false }) }));
vi.mock("./VoiceHost", () => ({ default: () => null }));
vi.mock("../menu/CommandMenu", () => ({ default: () => null }));

let root: Root;
let container: HTMLElement;
let dialogs: ReturnType<typeof useDialog>;
let path = "";
let toasts: string[] = [];
function Watch() {
  dialogs = useDialog();
  path = useLocation().pathname;
  toasts = useToastState().map(({ title }) => title);
  return null;
}

async function open(at: string) {
  await act(async () => root.render(
    <MemoryRouter initialEntries={[at]}><ToastProvider><DialogProvider><Watch /><CommandRuntime /></DialogProvider></ToastProvider></MemoryRouter>,
  ));
  // The parts are loaded on demand.
  await act(async () => { await import("./ClassicReturn"); });
}
const floating = () => container.querySelector<HTMLButtonElement>(".cmd-return[data-floating] .cmd-return__button");

beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  session.companies = [{ id: "company-1", issuePrefix: "ACM" }];
  updateCommandPreferences({ ...DEFAULT_COMMAND_PREFERENCES, interfaceMode: "classic", classicNoteSeen: true });
  act(() => resetClassicNote());
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete window.wisposDesktop;
});

it("says in the classic view how to leave full screen, which has no button there", async () => {
  const state = { fullScreen: true, opensFullScreen: true };
  window.wisposDesktop = {
    version: 1,
    window: { getState: async () => state, onState: () => () => undefined, setFullScreen: () => undefined, setOpensFullScreen: () => undefined },
  } as unknown as WisposDesktopBridge;
  await open("/ACM/dashboard");
  expect(toasts).toEqual(["Press F11 to leave full screen"]);
});

describe("the way back while the setup covers classic", () => {
  it("floats over the setup, and leaves it for the command screen", async () => {
    await open("/ACM/dashboard");
    // The page's own toolbar has it.
    expect(floating()).toBeNull();

    // Classic opens an unfinished setup by itself.
    await act(async () => dialogs.openOnboarding({ companyId: "company-1", initialStep: 4 }));
    await vi.waitFor(() => expect(floating()?.textContent).toBe("Wisp view"));

    await act(async () => floating()!.click());
    expect(getCommandPreferences().interfaceMode).toBe("command");
    expect(dialogs.onboardingOpen).toBe(false);
    expect(path).toBe("/ACM/command");
    expect(floating()).toBeNull();
  });

  it("also leaves the setup that has its own address", async () => {
    session.companies = [];
    await open("/onboarding");
    await vi.waitFor(() => expect(floating()).not.toBeNull());
    await act(async () => floating()!.click());
    expect(getCommandPreferences().interfaceMode).toBe("command");
    expect(dialogs.onboardingRouteDismissed).toBe(true);
    expect(path).toBe("/");
  });

  it("is not there over the setup in the command view, which closes to the command screen", async () => {
    updateCommandPreferences({ interfaceMode: "command" });
    await open("/ACM/command");
    await act(async () => dialogs.openOnboarding({ companyId: "company-1", initialStep: 4 }));
    expect(container.querySelector(".cmd-return")).toBeNull();
  });
});
