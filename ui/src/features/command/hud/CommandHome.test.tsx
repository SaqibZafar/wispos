// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WisposDesktopBridge } from "../contract";
import { updateCommandPreferences } from "../preferences";
import { CommandHome } from "./CommandHome";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("./CommandScreen", () => ({ default: () => { throw new Error("The graphics driver went away."); } }));
vi.mock("@/lib/router", () => ({ Navigate: () => null, useParams: () => ({}) }));
vi.mock("@/hooks/useCompanyHomePath", () => ({ useCompanyHomePath: () => ({ path: "/dashboard", loaded: true, error: null, retry: vi.fn() }) }));

let root: Root;
let container: HTMLElement;
const setFullScreen = vi.fn();
const buttons = () => [...container.querySelectorAll("button")].map((button) => button.textContent);

async function openInWindow(fullScreen: boolean) {
  window.wisposDesktop = {
    version: 1, startId: "start-1",
    window: { getState: async () => ({ fullScreen, opensFullScreen: false }), onState: () => () => {}, setFullScreen, setOpensFullScreen: vi.fn() },
  } as unknown as WisposDesktopBridge;
  await act(async () => root.render(<CommandHome />));
  await act(async () => { await vi.dynamicImportSettled(); });
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  updateCommandPreferences({ interfaceMode: "command" });
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete window.wisposDesktop;
  vi.restoreAllMocks();
});

it("offers the classic view and another try when the command screen fails", async () => {
  await openInWindow(false);
  expect(container.textContent).toContain("The graphics driver went away.");
  expect(buttons()).toEqual(["Classic view", "Try again"]);
});

it("shows the way out of full screen then, since the top bar and Windows' title bar are both gone", async () => {
  await openInWindow(true);
  expect(buttons()).toEqual(["Leave full screen", "Classic view", "Try again"]);
  act(() => container.querySelector("button")!.click());
  expect(setFullScreen).toHaveBeenCalledWith(false);
});
