// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VoiceAssistant } from "../contract";
import { DEFAULT_COMMAND_PREFERENCES, updateCommandPreferences } from "../preferences";
import { BarAnswer, BarAsk } from "./BarAsk";
import { publishVoice } from "./voice-store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const voice = (patch: Partial<VoiceAssistant> = {}) => ({
  availability: "ready", detail: null, installProgress: null, phase: "idle", micOn: false, partial: "", turns: [],
  agentName: null, background: [], stopping: false, stats: { sttMs: null, firstAudioMs: null, sttDevice: null, ttsDevice: null },
  getLevels: () => ({ mic: 0, voice: 0 }), install: vi.fn(), startListening: vi.fn(), stopListening: vi.fn(), submit: vi.fn(),
  preview: vi.fn(), interrupt: vi.fn(), silence: vi.fn(), stopWork: vi.fn(), ...patch,
}) as VoiceAssistant;

let root: Root;
let container: HTMLElement;

function Bar() {
  const anchor = useRef<HTMLDivElement>(null);
  return <><div ref={anchor}><BarAsk /></div><BarAnswer anchor={anchor} /></>;
}

beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  updateCommandPreferences({ ...DEFAULT_COMMAND_PREFERENCES, persona: "ultron" });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  act(() => publishVoice(null));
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

  it("offers to stop work still going on in the background, and says while it stops", () => {
    const assistant = voice({ background: [{ agentId: "a1", agentName: "CEO" }] });
    act(() => publishVoice(assistant));
    act(() => root.render(<Bar />));
    const stop = container.querySelector<HTMLButtonElement>(".cmd-barask__go")!;
    expect(stop.textContent).toContain("Stop CEO");
    act(() => stop.click());
    expect(assistant.stopWork).toHaveBeenCalledTimes(1);
    act(() => publishVoice(voice({ background: [{ agentId: "a1", agentName: "CEO" }], stopping: true })));
    const waiting = container.querySelector<HTMLButtonElement>(".cmd-barask__go")!;
    expect(waiting.textContent).toBe("Stopping…");
    expect(waiting.disabled).toBe(true);
  });

  it("shows the answer right under the bar, with a way to close it", () => {
    const now = Date.now();
    act(() => publishVoice(voice({ turns: [{ id: "t1", role: "assistant", text: "Four tasks wait in the backlog.", at: now, live: false }] })));
    act(() => root.render(<Bar />));
    const answer = document.querySelector<HTMLElement>(".cmd-said")!;
    expect(answer.textContent).toContain("Ultron");
    expect(answer.textContent).toContain("Four tasks wait in the backlog.");
    expect(answer.style.top).toBe(`${container.firstElementChild!.getBoundingClientRect().bottom + 8}px`);
    act(() => answer.querySelector<HTMLButtonElement>("button[aria-label='Close']")!.click());
    expect(document.querySelector(".cmd-said")).toBeNull();
  });

  it("does not offer Stop again while it stops", () => {
    act(() => publishVoice(voice({ phase: "thinking", turns: [{ id: "t1", role: "assistant", text: "Stopping…", at: Date.now(), live: true }] })));
    act(() => root.render(<Bar />));
    expect(document.querySelector(".cmd-said")!.textContent).toContain("Stop");
    expect(document.querySelector(".cmd-said button")).not.toBeNull();
    act(() => publishVoice(voice({ phase: "thinking", stopping: true, turns: [{ id: "t1", role: "assistant", text: "Stopping…", at: Date.now(), live: true }] })));
    expect(document.querySelector(".cmd-said")!.textContent).toContain("Stopping…");
    expect(document.querySelector(".cmd-said button")).toBeNull();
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
