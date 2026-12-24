// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The real panel focuses its filter as it mounts, like this one.
vi.mock("./MenuPanel", () => ({
  default: () => <div role="dialog" aria-label="Menu"><input autoFocus aria-label="Find" /></div>,
}));

const { default: CommandMenu } = await import("./CommandMenu");
const { closeCommandMenu, openCommandMenu } = await import("./menu-store");

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => closeCommandMenu());
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

async function settle() {
  for (let i = 0; i < 5; i += 1) await act(async () => { await Promise.resolve(); });
}

describe("CommandMenu focus", () => {
  it("gives focus back to the button that opened it, although its field took focus on open", async () => {
    const button = document.createElement("button");
    button.textContent = "Menu";
    document.body.appendChild(button);
    act(() => root.render(<CommandMenu />));

    button.focus();
    act(() => openCommandMenu());
    await settle();
    expect(document.activeElement?.tagName).toBe("INPUT");

    act(() => closeCommandMenu());
    expect(document.activeElement).toBe(button);
  });

  it("leaves focus alone when the menu was opened from nowhere in particular", async () => {
    act(() => root.render(<CommandMenu />));
    act(() => openCommandMenu());
    await settle();
    act(() => closeCommandMenu());
    expect(document.activeElement).toBe(document.body);
  });
});
