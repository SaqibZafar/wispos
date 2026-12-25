// @vitest-environment jsdom

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { ToastProvider } from "@/context/ToastContext";
import { AgentBubbleActionRow } from "./AgentBubbleActionRow";
import { OutputFeedbackButtons } from "./OutputFeedbackButtons";
import chatThread from "./IssueChatThread.tsx?raw";
import generalSettings from "../pages/InstanceGeneralSettings.tsx?raw";

// A shared vote goes to the company behind Paperclip. Whoever is asked has to read that name, not ours.
const RECEIVER = "Paperclip Labs";

let root: Root | null = null;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  act(() => root?.unmount());
  document.body.replaceChildren();
});

function askedAfterAVote(buttons: ReactNode): string {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root!.render(<ToastProvider>{buttons}</ToastProvider>));
  const helpful = [...document.querySelectorAll("button")].find((button) =>
    (button.getAttribute("aria-label") ?? button.textContent)?.trim() === "Helpful");
  act(() => helpful!.click());
  return document.querySelector('[role="dialog"]')?.textContent ?? "";
}

it("names who gets a shared vote before it is shared", () => {
  const onVote = vi.fn(async () => {});
  expect(askedAfterAVote(<OutputFeedbackButtons onVote={onVote} />)).toContain(`shared with ${RECEIVER}.`);
  act(() => root!.unmount());
  expect(askedAfterAVote(
    <AgentBubbleActionRow copyText="" feedback={{ activeVote: null, sharingPreference: "prompt", termsUrl: null, onVote }} />,
  )).toContain(`shared with ${RECEIVER}.`);
  expect(onVote).not.toHaveBeenCalled();
});

it("names them in a task's chat and in the settings, too", () => {
  expect(/can be shared with\s+([^.]+)\./.exec(chatThread)?.[1]).toBe(RECEIVER);
  expect(/send the voted AI output to\s+([^.]+)\./.exec(generalSettings)?.[1]).toBe(RECEIVER);
});
