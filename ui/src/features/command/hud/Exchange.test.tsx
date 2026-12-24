// @vitest-environment jsdom
import { act, forwardRef, type AnchorHTMLAttributes } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommanderConfirmation } from "@paperclipai/shared";
import type { VoiceAssistant, VoiceTurn } from "../contract";
import { Caption } from "./Caption";
import { isLong } from "./Exchange";
import { useTalkKeys } from "./talk";
import { HOLD_MS, resetExchange, useExchange } from "./use-spoken";
import { publishVoice } from "./voice-store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/lib/router", () => ({
  Link: forwardRef<HTMLAnchorElement, AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }>(({ to, ...props }, ref) => <a ref={ref} href={to} {...props} />),
}));
// The real one needs the app's theme; here it only counts that the answer is given to it.
vi.mock("@/components/MarkdownBody", () => ({ MarkdownBody: ({ children }: { children: string }) => <div data-markdown>{children}</div> }));
vi.mock("@/lib/connectivity", () => ({ useConnectivity: () => ({ status: "online" }), useConnectivityStore: () => ({ probeNow: vi.fn() }) }));

const voice = (patch: Partial<VoiceAssistant> = {}) => ({
  availability: "ready", detail: null, installProgress: null, phase: "idle", attending: false, micOn: false, partial: "", turns: [], passing: null,
  activity: null, confirmations: [], working: false, stopping: false, calledAt: 0, stats: { sttMs: null, firstAudioMs: null, sttDevice: null, ttsDevice: null },
  getLevels: () => ({ mic: 0, voice: 0 }), install: vi.fn(), startListening: vi.fn(), stopListening: vi.fn(), submit: vi.fn(), decide: vi.fn(),
  preview: vi.fn(), interrupt: vi.fn(), silence: vi.fn(), stopWork: vi.fn(), ...patch,
}) as VoiceAssistant;
const turn = (id: string, role: VoiceTurn["role"], text: string, live = false): VoiceTurn => ({ id, role, text, at: Date.now(), live });
const asked = (text = "What needs me?") => turn("q1", "operator", text);
const confirmation = (patch: Partial<CommanderConfirmation> = {}): CommanderConfirmation =>
  ({ id: "c1", action: "Delete the project Website in Acme?", detail: "Its 4 tasks go with it.", dangerous: false, decision: null, ...patch });

let root: Root;
let container: HTMLElement;

function Screen() {
  useTalkKeys(true);
  return <Caption exchange={useExchange()} conversation="/commander"><p className="briefing">Nobody is working right now.</p></Caption>;
}

const shown = () => container.querySelector(".cmd-exchange");
const answerText = () => container.querySelector(".cmd-exchange__line, .cmd-exchange__reading")?.textContent ?? null;
const briefing = () => container.querySelector(".briefing");
const announced = () => container.querySelector(".sr-only[role='status']")?.textContent ?? "";
const button = (name: string) => [...container.querySelectorAll("button")].find((candidate) => candidate.textContent === name || candidate.getAttribute("aria-label") === name);
const escape = () => act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });

/** The operator asked, the answer was spoken, and now nothing more is said. */
function answered(assistant: VoiceAssistant) {
  act(() => publishVoice(voice({ phase: "thinking", turns: [asked()] })));
  act(() => publishVoice(voice({ phase: "speaking", turns: assistant.turns })));
  act(() => publishVoice(assistant));
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-03-02T10:00:00Z") });
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() => publishVoice(voice()));
  act(() => resetExchange());
  act(() => root.render(<Screen />));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  act(() => publishVoice(null));
  vi.useRealTimers();
});

describe("while it works", () => {
  it("shows the question small and what the commander does as a quiet line, then the words as they come", () => {
    act(() => publishVoice(voice({ phase: "thinking", turns: [asked()], working: true, activity: "Reading the tasks of Acme" })));
    expect(container.querySelector(".cmd-exchange__asked")?.textContent).toBe("What needs me?");
    expect(container.querySelector(".cmd-exchange__activity")?.textContent).toBe("Reading the tasks of Acme");
    expect(briefing()).toBeNull();

    act(() => publishVoice(voice({ phase: "speaking", turns: [asked(), turn("a1", "assistant", "Two approvals", true)], working: true })));
    expect(answerText()).toBe("Two approvals");
    expect(container.querySelector(".cmd-exchange__activity")).toBeNull();
    // No way to close what is still being said: Stop is in the message bar.
    expect(button("Close")).toBeUndefined();
  });

  it("shows an answer with the question it belongs to, also when a later one was asked meanwhile", () => {
    const answer = { ...turn("a1", "assistant", "The memo is ready."), question: "Draft the memo" };
    act(() => publishVoice(voice({ phase: "speaking", working: true, turns: [turn("q0", "operator", "Draft the memo"), asked(), answer] })));
    expect(container.querySelector(".cmd-exchange__asked")?.textContent).toBe("Draft the memo");
    act(() => publishVoice(voice({ phase: "thinking", working: true, turns: [turn("q0", "operator", "Draft the memo"), answer, asked()] })));
    expect(container.querySelector(".cmd-exchange__asked")?.textContent).toBe("What needs me?");
  });

  it("shows no question with what answers none", () => {
    const notice = { ...turn("a1", "assistant", "No microphone was found."), question: "" };
    answered(voice({ turns: [asked(), notice] }));
    expect(answerText()).toBe("No microphone was found.");
    expect(container.querySelector(".cmd-exchange__asked")).toBeNull();
  });

  it("shows what is heard while the operator speaks", () => {
    act(() => publishVoice(voice({ phase: "listening", partial: "how is" })));
    expect(container.querySelector(".cmd-exchange__asked")?.textContent).toBe("how is");
  });
});

describe("after it was spoken", () => {
  it("stays readable for at least 12 seconds, then the briefing comes back", () => {
    answered(voice({ turns: [asked(), turn("a1", "assistant", "Nothing needs you.")] }));
    expect(answerText()).toBe("Nothing needs you.");
    act(() => vi.advanceTimersByTime(HOLD_MS - 100));
    expect(answerText()).toBe("Nothing needs you.");
    act(() => vi.advanceTimersByTime(200));
    expect(shown()).toBeNull();
    expect(briefing()).not.toBeNull();
  });

  it("stays while it only listens in case something follows, and goes when something does", () => {
    const turns = [asked(), turn("a1", "assistant", "Nothing needs you.")];
    answered(voice({ phase: "listening", turns }));
    expect(answerText()).toBe("Nothing needs you.");
    expect(button("Close")).toBeDefined();
    act(() => publishVoice(voice({ phase: "listening", attending: true, turns })));
    expect(answerText()).toBeNull();
    expect(shown()?.textContent).toBe("Listening…");
    act(() => publishVoice(voice({ phase: "listening", attending: true, partial: "and how", turns })));
    expect(shown()?.textContent).toBe("and how");
  });

  it("does not come back when only the name is said later: the short word shows instead, then that it listens", () => {
    const turns = [asked(), turn("a1", "assistant", "Nothing needs you.")];
    answered(voice({ turns }));
    act(() => vi.advanceTimersByTime(HOLD_MS + 5_000));
    expect(shown()).toBeNull();
    act(() => publishVoice(voice({ phase: "speaking", passing: "Yes?", turns })));
    expect(shown()?.textContent).toBe("Yes?");
    act(() => publishVoice(voice({ phase: "listening", turns })));
    expect(shown()?.textContent).toBe("Listening…");
    act(() => publishVoice(voice({ turns })));
    expect(shown()).toBeNull();
    // A voice sample in the settings is no part of the conversation.
    act(() => publishVoice(voice({ phase: "speaking", turns })));
    expect(shown()).toBeNull();
  });

  it("makes way for the short word and what follows it when the name is said while it is still on screen", () => {
    const turns = [asked(), turn("a1", "assistant", "Nothing needs you.")];
    answered(voice({ phase: "listening", turns }));
    act(() => vi.advanceTimersByTime(3_000));
    act(() => publishVoice(voice({ phase: "listening", attending: true, turns })));
    const calledAt = Date.now();
    act(() => publishVoice(voice({ phase: "listening", passing: "Yes?", turns, calledAt })));
    expect(shown()?.textContent).toBe("Listening…");
    act(() => publishVoice(voice({ phase: "speaking", passing: "Yes?", turns, calledAt })));
    expect(shown()?.textContent).toBe("Yes?");
    act(() => publishVoice(voice({ phase: "listening", turns, calledAt })));
    expect(shown()?.textContent).toBe("Listening…");
    act(() => publishVoice(voice({ turns, calledAt })));
    expect(shown()).toBeNull();
  });

  it("makes way for the operator's words while they are worked out", () => {
    const turns = [asked(), turn("a1", "assistant", "Nothing needs you.")];
    answered(voice({ phase: "listening", turns }));
    act(() => publishVoice(voice({ phase: "thinking", attending: true, partial: "And how is", turns })));
    expect(container.querySelector(".cmd-exchange__asked")?.textContent).toBe("And how is");
    expect(answerText()).toBeNull();
  });

  it("stays half a second for each word of a longer answer", () => {
    const words = Array.from({ length: 60 }, (_, index) => `word${index}`).join(" ");
    answered(voice({ turns: [asked(), turn("a1", "assistant", words)] }));
    act(() => vi.advanceTimersByTime(29_000));
    expect(shown()).not.toBeNull();
    act(() => vi.advanceTimersByTime(1_100));
    expect(shown()).toBeNull();
  });

  it("stays while the pointer is on it, and a little after it left", () => {
    answered(voice({ turns: [asked(), turn("a1", "assistant", "Nothing needs you.")] }));
    act(() => { shown()!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })); });
    act(() => vi.advanceTimersByTime(HOLD_MS * 3));
    expect(shown()).not.toBeNull();
    act(() => { shown()!.dispatchEvent(new PointerEvent("pointerout", { bubbles: true })); });
    act(() => vi.advanceTimersByTime(3_000));
    expect(shown()).not.toBeNull();
    act(() => vi.advanceTimersByTime(1_100));
    expect(shown()).toBeNull();
  });

  it("stays while the keyboard focus is in it", () => {
    answered(voice({ turns: [asked(), turn("a1", "assistant", "Nothing needs you.")] }));
    act(() => container.querySelector<HTMLAnchorElement>(".cmd-exchange__foot a")!.focus());
    act(() => vi.advanceTimersByTime(HOLD_MS * 3));
    expect(shown()).not.toBeNull();
    act(() => container.querySelector<HTMLAnchorElement>(".cmd-exchange__foot a")!.blur());
    act(() => vi.advanceTimersByTime(4_100));
    expect(shown()).toBeNull();
  });

  it("goes at once with its close button or with Esc", () => {
    answered(voice({ turns: [asked(), turn("a1", "assistant", "Nothing needs you.")] }));
    act(() => button("Close")!.click());
    expect(shown()).toBeNull();
    expect(briefing()).not.toBeNull();

    answered(voice({ turns: [asked("And now?"), turn("a2", "assistant", "Still nothing.")] }));
    expect(answerText()).toBe("Still nothing.");
    escape();
    expect(shown()).toBeNull();
  });

  it("hands the keyboard focus to the message field when its close button is used, instead of dropping it to the page", () => {
    const field = container.appendChild(Object.assign(document.createElement("input"), { id: "command-message" }));
    answered(voice({ turns: [asked(), turn("a1", "assistant", "Nothing needs you.")] }));
    act(() => button("Close")!.focus());
    act(() => button("Close")!.click());
    expect(shown()).toBeNull();
    expect(document.activeElement).toBe(field);
  });

  it("is replaced by the next question", () => {
    answered(voice({ turns: [asked(), turn("a1", "assistant", "Nothing needs you.")] }));
    act(() => publishVoice(voice({ phase: "thinking", turns: [asked(), turn("a1", "assistant", "Nothing needs you."), turn("q2", "operator", "And Friday?")] })));
    expect(container.querySelector(".cmd-exchange__asked")?.textContent).toBe("And Friday?");
    expect(answerText()).toBeNull();
  });

  it("leads to the earlier conversation on the commander's page", () => {
    answered(voice({ turns: [asked(), turn("a1", "assistant", "Nothing needs you.")] }));
    expect(container.querySelector(".cmd-exchange__foot a")?.getAttribute("href")).toBe("/commander#conversation");
    expect(container.querySelector(".cmd-exchange__foot a")?.textContent).toBe("Earlier conversation");
  });
});

describe("a long answer", () => {
  const long = `Here is the week:\n\n| Organization | Open |\n| --- | --- |\n| Acme | 4 |\n\n${"Friday finished the launch plan and Ada reviewed it. ".repeat(6)}`;

  it("is read at normal size with its Markdown, scrolling inside, instead of the large line", async () => {
    expect(isLong("Nothing needs you.")).toBe(false);
    expect(isLong(long)).toBe(true);
    expect(isLong("Three things:\n- one\n- two")).toBe(true);
    await act(async () => answered(voice({ turns: [asked(), turn("a1", "assistant", long)] })));
    expect(container.querySelector(".cmd-exchange__line")).toBeNull();
    expect(shown()?.hasAttribute("data-long")).toBe(true);
    const reading = container.querySelector<HTMLElement>(".cmd-exchange__reading")!;
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(reading.querySelector("[data-markdown]")?.textContent).toBe(long);
  });

  it("follows the words while they are written, unless the operator scrolled up", () => {
    const writing = (text: string) => publishVoice(voice({ phase: "speaking", working: true, turns: [asked(), turn("a1", "assistant", text, true)] }));
    act(() => publishVoice(voice({ phase: "thinking", turns: [asked()] })));
    act(() => writing(long));
    const reading = container.querySelector<HTMLElement>(".cmd-exchange__reading")!;
    let height = 1_000;
    Object.defineProperty(reading, "scrollHeight", { get: () => height, configurable: true });
    Object.defineProperty(reading, "clientHeight", { get: () => 300, configurable: true });
    act(() => writing(`${long} More.`));
    expect(reading.scrollTop).toBe(1_000);

    reading.scrollTop = 200;
    act(() => { reading.dispatchEvent(new Event("scroll")); });
    height = 1_200;
    act(() => writing(`${long} More. And more.`));
    expect(reading.scrollTop).toBe(200);
  });
});

describe("the operator's word", () => {
  it("asks each question with its detail, and one answer through the buttons is for all of them", () => {
    const assistant = voice({ turns: [asked("Clean up Acme"), turn("a1", "assistant", "I need your word on two things.")], confirmations: [confirmation(), confirmation({ id: "c2", action: "Pause Friday in Acme?", detail: null })] });
    answered(assistant);
    const questions = [...container.querySelectorAll(".cmd-confirm li")].map((item) => item.textContent);
    expect(questions).toEqual(["Delete the project Website in Acme?Its 4 tasks go with it.", "Pause Friday in Acme?"]);
    expect([...container.querySelectorAll(".cmd-confirm button")].map((item) => item.textContent)).toEqual(["No", "Yes, do it"]);
    act(() => button("Yes, do it")!.click());
    expect(assistant.decide).toHaveBeenCalledWith(true);
    expect(button("No")!.disabled).toBe(true);
  });

  it("can be refused", () => {
    const assistant = voice({ turns: [asked("Clean up Acme"), turn("a1", "assistant", "Shall I?")], confirmations: [confirmation()] });
    answered(assistant);
    act(() => button("No")!.click());
    expect(assistant.decide).toHaveBeenCalledWith(false);
  });

  it("says when an action cannot be undone, and colours its yes", () => {
    answered(voice({ turns: [asked("Clean up Acme"), turn("a1", "assistant", "Shall I?")], confirmations: [confirmation({ dangerous: true })] }));
    expect(container.querySelector(".cmd-confirm__danger")?.textContent).toBe("This cannot be undone.");
    expect(button("Yes, do it")!.hasAttribute("data-danger")).toBe(true);
  });

  it("stays until it is answered, also after the words have gone, and never takes the focus by itself", () => {
    answered(voice({ turns: [asked("Clean up Acme"), turn("a1", "assistant", "Shall I?")], confirmations: [confirmation()] }));
    expect(container.contains(document.activeElement)).toBe(false);
    act(() => vi.advanceTimersByTime(HOLD_MS * 5));
    escape();
    expect(answerText()).toBeNull();
    expect(button("Yes, do it")).toBeDefined();
    act(() => publishVoice(voice({ turns: [asked("Clean up Acme"), turn("a1", "assistant", "Shall I?")], confirmations: [confirmation({ decision: "agreed" })] })));
    expect(button("Yes, do it")).toBeUndefined();
  });
});

describe("for a screen reader", () => {
  it("announces the finished answer once, not every word while it is written", () => {
    act(() => publishVoice(voice({ phase: "thinking", turns: [asked()] })));
    act(() => publishVoice(voice({ phase: "speaking", working: true, turns: [asked(), turn("a1", "assistant", "Two", true)] })));
    expect(announced()).toBe("");
    act(() => publishVoice(voice({ phase: "speaking", working: true, turns: [asked(), turn("a1", "assistant", "Two approvals", true)] })));
    expect(announced()).toBe("");
    act(() => publishVoice(voice({ phase: "speaking", turns: [asked(), turn("a1", "assistant", "Two approvals wait.")] })));
    expect(announced()).toBe("Two approvals wait.");

    // On another page the same answer is not announced again.
    act(() => root.unmount());
    root = createRoot(container);
    act(() => root.render(<Screen />));
    expect(announced()).toBe("");
  });
});
