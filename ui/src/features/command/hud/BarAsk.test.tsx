// @vitest-environment jsdom
import { act, forwardRef, useRef, type AnchorHTMLAttributes } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VoiceAssistant } from "../contract";
import { DEFAULT_COMMAND_PREFERENCES, updateCommandPreferences } from "../preferences";
import { BarAnswer, BarAsk } from "./BarAsk";
import { resetExchange } from "./use-spoken";
import { publishVoice } from "./voice-store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/lib/router", () => ({
  Link: forwardRef<HTMLAnchorElement, AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }>(({ to, ...props }, ref) => <a ref={ref} href={to} {...props} />),
}));
// The real one needs the app's theme; here it only counts that the answer is given to it.
vi.mock("@/components/MarkdownBody", () => ({ MarkdownBody: ({ children }: { children: string }) => <div data-markdown>{children}</div> }));

const voice = (patch: Partial<VoiceAssistant> = {}) => ({
  availability: "ready", detail: null, installProgress: null, phase: "idle", attending: false, micOn: false, partial: "", turns: [], passing: null, calledAt: 0,
  activity: null, confirmations: [], working: false, stopping: false, stats: { sttMs: null, firstAudioMs: null, sttDevice: null, ttsDevice: null },
  getLevels: () => ({ mic: 0, voice: 0 }), install: vi.fn(), startListening: vi.fn(), stopListening: vi.fn(), submit: vi.fn(), decide: vi.fn(),
  preview: vi.fn(), interrupt: vi.fn(), silence: vi.fn(), stopWork: vi.fn(), ...patch,
}) as VoiceAssistant;

let root: Root;
let container: HTMLElement;

function Bar() {
  const anchor = useRef<HTMLDivElement>(null);
  return <><div ref={anchor}><BarAsk /></div><BarAnswer anchor={anchor} conversation="/commander" /></>;
}

beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  updateCommandPreferences({ ...DEFAULT_COMMAND_PREFERENCES, persona: "ultron" });
  act(() => publishVoice(null));
  act(() => resetExchange());
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("the field in the bar", () => {
  it("sends what is typed to the assistant, as the command screen does", () => {
    const assistant = voice();
    act(() => publishVoice(assistant));
    act(() => root.render(<Bar />));
    const input = container.querySelector("input")!;
    expect(input.getAttribute("aria-label")).toBe("Message to Ultron");
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(input, "open the tasks");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => container.querySelector("form")!.requestSubmit());
    expect(assistant.submit).toHaveBeenCalledWith("open the tasks");
    expect(input.value).toBe("");
  });

  it("offers to stop a request that is still worked on while nobody waits for it, and says while it stops", () => {
    const assistant = voice({ working: true });
    act(() => publishVoice(assistant));
    act(() => root.render(<Bar />));
    const stop = container.querySelector<HTMLButtonElement>(".cmd-barask__go")!;
    expect(stop.textContent).toContain("Stop");
    act(() => stop.click());
    expect(assistant.stopWork).toHaveBeenCalledTimes(1);
    act(() => publishVoice(voice({ working: true, stopping: true })));
    const waiting = container.querySelector<HTMLButtonElement>(".cmd-barask__go")!;
    expect(waiting.textContent).toBe("Stopping…");
    expect(waiting.disabled).toBe(true);
  });

  it("offers Stop while the assistant is busy", () => {
    const assistant = voice({ phase: "thinking" });
    act(() => publishVoice(assistant));
    act(() => root.render(<Bar />));
    const stop = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Stop"))!;
    act(() => stop.click());
    expect(assistant.interrupt).toHaveBeenCalled();
  });
});

describe("the answer under the bar", () => {
  const exchange = (answer: string) => voice({
    turns: [
      { id: "q1", role: "operator", text: "What is waiting?", at: Date.now(), live: false },
      { id: "a1", role: "assistant", text: answer, at: Date.now(), live: false },
    ],
  });

  it("shows the question and the answer right under the bar, with a way to close it", () => {
    act(() => publishVoice(voice()));
    act(() => root.render(<Bar />));
    act(() => publishVoice(exchange("Four tasks wait in the backlog.")));
    const answer = document.querySelector<HTMLElement>(".cmd-said")!;
    expect(answer.querySelector(".cmd-exchange__asked")?.textContent).toBe("What is waiting?");
    expect(answer.querySelector(".cmd-exchange__line")?.textContent).toBe("Four tasks wait in the backlog.");
    expect(answer.style.top).toBe(`${container.firstElementChild!.getBoundingClientRect().bottom + 8}px`);
    const close = answer.querySelector<HTMLButtonElement>("button[aria-label='Close']")!;
    act(() => close.focus());
    act(() => close.click());
    expect(document.querySelector(".cmd-said")).toBeNull();
    // Not dropped to the start of the page: the next question is typed where this one was.
    expect(document.activeElement).toBe(container.querySelector("input"));
  });

  it("can be read whole when it is long, with its Markdown, as on the command screen", async () => {
    act(() => publishVoice(voice()));
    act(() => root.render(<Bar />));
    const long = `Three things need you:\n\n- ${"An approval for the budget of Acme. ".repeat(4)}\n- A question from Friday.\n- A failed run.`;
    await act(async () => publishVoice(exchange(long)));
    const reading = document.querySelector<HTMLElement>(".cmd-said .cmd-exchange__reading")!;
    expect(reading.tabIndex).toBe(0);
    await vi.waitFor(() => expect(reading.querySelector("[data-markdown]")?.textContent).toBe(long));
  });

  it("leaves the stopping to the field: no second Stop under the bar", () => {
    act(() => publishVoice(voice()));
    act(() => root.render(<Bar />));
    act(() => publishVoice(voice({ phase: "thinking", turns: [{ id: "q1", role: "operator", text: "Stop everything", at: Date.now(), live: false }] })));
    expect(document.querySelector(".cmd-said")!.textContent).toContain("One moment…");
    expect(document.querySelector(".cmd-said button")).toBeNull();
  });
});
