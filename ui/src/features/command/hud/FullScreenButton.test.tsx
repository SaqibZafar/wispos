// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider, useToastState } from "@/context/ToastContext";
import type { DesktopWindowState, WisposDesktopBridge } from "../contract";
import { updateCommandPreferences } from "../preferences";
import { FullScreenButton, FullScreenNote, resetFullScreenNote } from "./FullScreenButton";
import { FullScreenSetting } from "./FullScreenSetting";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The desktop app's window as preload.js offers it; `change` is the main process telling every window. */
function fakeWindow(initial: DesktopWindowState) {
  let state = initial;
  const listeners = new Set<(state: DesktopWindowState) => void>();
  const change = (patch: Partial<DesktopWindowState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener(state);
  };
  const bridge: NonNullable<WisposDesktopBridge["window"]> = {
    getState: async () => state,
    onState: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setFullScreen: vi.fn((on: boolean) => change({ fullScreen: on })),
    setOpensFullScreen: vi.fn((on: boolean) => change({ opensFullScreen: on })),
  };
  window.wisposDesktop = { version: 1, startId: "start-1", window: bridge } as WisposDesktopBridge;
  return { bridge, change, listeners };
}

let root: Root;
let container: HTMLElement;
const render = async (node: ReactNode) => {
  await act(async () => root.render(node));
};
const button = () => container.querySelector<HTMLButtonElement>("button.cmd-icon");
const toggle = () => container.querySelector<HTMLButtonElement>('[role="switch"]');

function Toasts() {
  return <ul>{useToastState().map((toast) => <li key={toast.id} data-toast>{toast.title}</li>)}</ul>;
}
const toasts = () => [...container.querySelectorAll("[data-toast]")].map((item) => item.textContent);

function setWebApi(supported: boolean) {
  Object.defineProperty(document, "fullscreenEnabled", { configurable: true, value: supported });
  Object.defineProperty(document, "fullscreenElement", { configurable: true, writable: true, value: null });
  const request = vi.fn(async () => {
    (document as { fullscreenElement: Element | null }).fullscreenElement = document.documentElement;
    document.dispatchEvent(new Event("fullscreenchange"));
  });
  const exit = vi.fn(async () => {
    (document as { fullscreenElement: Element | null }).fullscreenElement = null;
    document.dispatchEvent(new Event("fullscreenchange"));
  });
  Object.defineProperty(document.documentElement, "requestFullscreen", { configurable: true, value: supported ? request : undefined });
  Object.defineProperty(document, "exitFullscreen", { configurable: true, value: exit });
  return { request, exit };
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  setWebApi(false);
  resetFullScreenNote();
  updateCommandPreferences({ interfaceMode: "command" });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete window.wisposDesktop;
});

describe("the full screen button", () => {
  it("drives the desktop window and follows it when F11 is pressed", async () => {
    const { bridge, change } = fakeWindow({ fullScreen: false, opensFullScreen: false });
    await render(<FullScreenButton />);
    expect(button()?.getAttribute("aria-label")).toBe("Full screen");
    expect(button()?.title).toBe("Full screen (F11)");
    expect(button()?.getAttribute("aria-pressed")).toBe("false");

    await act(async () => button()?.click());
    expect(bridge.setFullScreen).toHaveBeenCalledWith(true);
    expect(button()?.getAttribute("aria-label")).toBe("Leave full screen");
    expect(button()?.title).toBe("Leave full screen (F11)");
    expect(button()?.getAttribute("aria-pressed")).toBe("true");

    // F11 is handled by the app; the page only hears of the result.
    await act(async () => change({ fullScreen: false }));
    expect(button()?.getAttribute("aria-label")).toBe("Full screen");
  });

  it("stops listening to the window when it goes away", async () => {
    const { listeners } = fakeWindow({ fullScreen: false, opensFullScreen: false });
    await render(<FullScreenButton />);
    expect(listeners.size).toBe(1);
    act(() => root.unmount());
    expect(listeners.size).toBe(0);
    root = createRoot(container);
  });

  it("uses the browser's full screen where there is no desktop window", async () => {
    const { request, exit } = setWebApi(true);
    await render(<FullScreenButton />);
    expect(button()?.getAttribute("aria-label")).toBe("Full screen");
    await act(async () => button()?.click());
    expect(request).toHaveBeenCalled();
    expect(button()?.getAttribute("aria-pressed")).toBe("true");
    await act(async () => button()?.click());
    expect(exit).toHaveBeenCalled();
    expect(button()?.getAttribute("aria-label")).toBe("Full screen");
  });

  it("uses the browser's full screen in a desktop app before 0.5", async () => {
    setWebApi(true);
    window.wisposDesktop = { version: 1 } as WisposDesktopBridge;
    await render(<FullScreenButton />);
    expect(button()?.getAttribute("aria-label")).toBe("Full screen");
  });

  it("is not there where nothing can fill the screen", async () => {
    await render(<FullScreenButton />);
    expect(container.innerHTML).toBe("");
  });
});

describe("the full screen setting", () => {
  it("is kept by the desktop app and shows what it holds", async () => {
    const { bridge } = fakeWindow({ fullScreen: false, opensFullScreen: false });
    await render(<FullScreenSetting />);
    expect(container.querySelector("h2")?.textContent).toBe("Open in full screen");
    expect(container.textContent).toContain("F11");
    expect(container.textContent).toContain("full screen button");
    expect(toggle()?.getAttribute("aria-checked")).toBe("false");
    await act(async () => toggle()?.click());
    expect(bridge.setOpensFullScreen).toHaveBeenCalledWith(true);
    expect(toggle()?.getAttribute("aria-checked")).toBe("true");
    expect(bridge.setFullScreen).not.toHaveBeenCalled();
  });

  it("is not there in a browser or in a desktop app before 0.5", async () => {
    setWebApi(true);
    await render(<FullScreenSetting />);
    expect(container.innerHTML).toBe("");
    window.wisposDesktop = { version: 1 } as WisposDesktopBridge;
    await render(<FullScreenSetting key="older app" />);
    expect(container.innerHTML).toBe("");
  });
});

describe("the note in the classic view", () => {
  const renderNote = () => render(<ToastProvider><FullScreenNote /><Toasts /></ToastProvider>);

  it("says once how to leave full screen, since classic has no button for it", async () => {
    const { change } = fakeWindow({ fullScreen: false, opensFullScreen: false });
    updateCommandPreferences({ interfaceMode: "classic" });
    await renderNote();
    expect(toasts()).toEqual([]);
    await act(async () => change({ fullScreen: true }));
    expect(toasts()).toEqual(["Press F11 to leave full screen"]);

    await act(async () => change({ fullScreen: false }));
    await act(async () => change({ fullScreen: true }));
    expect(toasts()).toEqual(["Press F11 to leave full screen"]);
  });

  it("is said when the classic view is chosen while the window fills the screen", async () => {
    fakeWindow({ fullScreen: true, opensFullScreen: false });
    await renderNote();
    expect(toasts()).toEqual([]);
    await act(async () => updateCommandPreferences({ interfaceMode: "classic" }));
    expect(toasts()).toEqual(["Press F11 to leave full screen"]);
  });

  it("is not needed in a browser, whose own rules say how to leave", async () => {
    setWebApi(true);
    updateCommandPreferences({ interfaceMode: "classic" });
    await renderNote();
    expect(toasts()).toEqual([]);
  });
});
