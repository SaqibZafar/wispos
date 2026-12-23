// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandCoreProps, CoreAgent } from "../contract";
import { CommandCore } from "./CommandCore";
import type { FromRenderer, ToRenderer } from "./protocol";

const AGENTS: CoreAgent[] = [
  { id: "a", name: "Ada", status: "running" },
  { id: "b", name: "Support", status: "error" },
];
const levels = { mic: 0, voice: 0 };

let root: Root;
let container: HTMLElement;

const render = (props: Partial<CommandCoreProps> = {}) => act(() => root.render(
  <StrictMode>
    <CommandCore persona="jarvis" state="idle" agents={AGENTS} getLevels={() => levels} quality="high" {...props} />
  </StrictMode>,
));
const buttons = () => Array.from(container.querySelectorAll("button"));

beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("agents", () => {
  it("are buttons that say who they are and how they are doing", () => {
    const onAgentSelect = vi.fn();
    render({ onAgentSelect });
    expect(buttons().map((button) => button.getAttribute("aria-label"))).toEqual(["Ada, running", "Support, needs attention"]);
    buttons()[1].click();
    expect(onAgentSelect).toHaveBeenCalledWith("b");
  });

  it("beyond the limit are counted", () => {
    render({ agents: Array.from({ length: 47 }, (_, i) => ({ id: `${i}`, name: `Agent ${i}`, status: "idle" as const })) });
    expect(buttons()).toHaveLength(40);
    expect(container.textContent).toContain("7 more");
  });

  it("are left out of the dock orb", () => {
    render({ variant: "mini" });
    expect(buttons()).toHaveLength(0);
  });
});

describe("renderer", () => {
  class FakeWorker {
    static all: FakeWorker[] = [];
    onmessage: ((event: { data: FromRenderer }) => void) | null = null;
    onerror: (() => void) | null = null;
    sent: ToRenderer[] = [];
    terminate = vi.fn();
    constructor() { FakeWorker.all.push(this); }
    postMessage(message: ToRenderer) { this.sent.push(message); }
    say(message: FromRenderer) { act(() => this.onmessage?.({ data: message })); }
    last<T extends ToRenderer["type"]>(type: T) { return this.sent.filter((message) => message.type === type).at(-1) as Extract<ToRenderer, { type: T }> | undefined; }
  }
  let show: (visible: boolean) => void;

  beforeEach(() => {
    vi.useFakeTimers();
    FakeWorker.all = [];
    const seen = new Set<(entries: { isIntersecting: boolean }[]) => void>();
    show = (visible) => act(() => { seen.forEach((tell) => tell([{ isIntersecting: visible }])); vi.advanceTimersByTime(1); });
    vi.stubGlobal("Worker", FakeWorker);
    vi.stubGlobal("OffscreenCanvas", class {});
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    vi.stubGlobal("IntersectionObserver", class {
      constructor(private readonly tell: (entries: { isIntersecting: boolean }[]) => void) {}
      observe() { seen.add(this.tell); }
      disconnect() { seen.delete(this.tell); }
    });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
    Object.assign(HTMLCanvasElement.prototype, { transferControlToOffscreen: () => ({}) });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  });
  afterEach(() => {
    Reflect.deleteProperty(HTMLCanvasElement.prototype, "transferControlToOffscreen");
    vi.restoreAllMocks();
  });

  it("starts once, when there is something to see, and pauses out of sight", () => {
    render();
    act(() => { vi.advanceTimersByTime(1000); });
    expect(FakeWorker.all).toHaveLength(0);
    show(true);
    expect(FakeWorker.all).toHaveLength(1);
    const [worker] = FakeWorker.all;
    expect(worker.last("init")).toMatchObject({ size: { width: 800, height: 600 }, look: { persona: "jarvis", state: "idle" } });
    expect(worker.last("run")?.running).toBe(true);
    show(false);
    expect(worker.last("run")?.running).toBe(false);
  });

  it("follows the props without starting again", () => {
    render();
    show(true);
    render({ persona: "ultron", state: "working", agents: [...AGENTS, { id: "c", name: "Cai", status: "idle" }] });
    expect(FakeWorker.all).toHaveLength(1);
    expect(FakeWorker.all[0].last("look")?.look).toMatchObject({ persona: "ultron", state: "working" });
    expect(FakeWorker.all[0].last("agents")?.agents).toHaveLength(3);
  });

  it("frees the worker when it leaves the page", () => {
    render();
    show(true);
    act(() => root.render(null));
    const [worker] = FakeWorker.all;
    expect(worker.sent.at(-1)).toEqual({ type: "dispose" });
    expect(worker.terminate).not.toHaveBeenCalled();
    worker.say({ type: "disposed" });
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(container.querySelector("canvas")).toBeNull();
  });

  it("starts afresh after a lost context", () => {
    render();
    show(true);
    FakeWorker.all[0].say({ type: "lost" });
    act(() => { vi.advanceTimersByTime(500); });
    expect(FakeWorker.all).toHaveLength(2);
    expect(FakeWorker.all[1].last("agents")?.agents).toHaveLength(2);
    expect(container.querySelectorAll("canvas")).toHaveLength(1);
  });
});
