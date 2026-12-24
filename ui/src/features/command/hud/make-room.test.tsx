// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useMakeRoom } from "./make-room";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLElement;
let footTop = 0;
const fits: Array<() => void> = [];

function place(element: HTMLElement | null, top: () => number, height: number) {
  Object.defineProperty(element, "offsetTop", { configurable: true, get: top });
  Object.defineProperty(element, "offsetHeight", { configurable: true, value: height });
}

function Screen() {
  const screen = useRef<HTMLDivElement>(null);
  useMakeRoom(screen, true);
  return <div ref={screen}><header className="cmd-top" /><div className="cmd-core" /><div className="cmd-foot" /></div>;
}

beforeEach(() => {
  globalThis.ResizeObserver = class {
    constructor(private fit: () => void) { fits.push(fit); }
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver;
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  fits.length = 0;
});

function show(foot: number) {
  footTop = foot;
  act(() => root.render(<Screen />));
  place(container.querySelector(".cmd-top"), () => 0, 56);
  place(container.querySelector(".cmd-core"), () => 100, 500);
  place(container.querySelector(".cmd-foot"), () => footTop, 300);
  act(() => fits.forEach((fit) => fit()));
  return container.querySelector<HTMLElement>(".cmd-core")!.style;
}

describe("making room for the words under the core", () => {
  it("moves the core up and shrinks it to the room left above the words", () => {
    const core = show(56 + 400);
    expect(core.getPropertyValue("--cmd-room-scale")).toBe("0.889");
    expect(core.getPropertyValue("--cmd-room-y")).toBe("-94px");
    expect(core.getPropertyValue("--cmd-room-fade")).toBe("");
  });

  it("lets the core fade out instead of sliding under the top bar when the words leave too little room", () => {
    const core = show(56 + 120);
    expect(core.getPropertyValue("--cmd-room-fade")).toBe("0");
    footTop = 56 + 400;
    act(() => fits.forEach((fit) => fit()));
    expect(core.getPropertyValue("--cmd-room-fade")).toBe("");
  });
});
