import { useEffect, useReducer, useState, useSyncExternalStore } from "react";
import type { CommanderConfirmation } from "@paperclipai/shared";
import { markdownToPlainText } from "@/lib/markdown-plain-text";
import type { VoiceAssistant, VoiceTurn } from "../contract";
import { getExchange, getVoice, useVoice } from "./voice-store";

/** An answer stays readable for at least this long after it was spoken, */
export const HOLD_MS = 12_000;
/** and half a second for each word of a longer one. */
const WORD_MS = 500;
/** Once the pointer and the focus have left it, it still stays this long. */
const AFTER_LOOK_MS = 4_000;
/** A turn is written down just before the phase changes. */
const SLACK_MS = 2_000;

/** The question of the moment and what came back, as the command screen and the bar above a page show it. */
export interface Exchange {
  /** What the operator said or is saying; empty while listening before the first word. */
  asked: string;
  answer: VoiceTurn | null;
  /** "thinking" also while an answer is written that is not spoken. */
  phase: "listening" | "thinking" | "speaking" | "said";
  activity: string | null;
  /** Wait for the operator's word, and stay until it is given. */
  confirmations: readonly CommanderConfirmation[];
  /** False when only the confirmations are left: the words were closed or have been on screen long enough. */
  words: boolean;
  /** The newest turn shown: closing the words closes this one. */
  key: string;
  /** When the words go by themselves; null while they stay. */
  until: number | null;
}

let closed: string | null = null;
let looking = false;
let lookedAt = 0;
let version = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const readVersion = () => version;
const emit = () => {
  version += 1;
  for (const listener of [...listeners]) listener();
};

export const holdFor = (text: string) => Math.max(HOLD_MS, markdownToPlainText(text).split(/\s+/).filter(Boolean).length * WORD_MS);

export function readExchange(voice: VoiceAssistant | null, now = Date.now()): Exchange | null {
  if (!voice) return null;
  const { phase, turns, activity } = voice;
  const confirmations = voice.confirmations.filter((confirmation) => confirmation.decision === null);
  let at = turns.length - 1;
  while (at >= 0 && turns[at]!.role !== "operator") at -= 1;
  const question = turns[at];
  const answer = turns.length - 1 > at ? turns[turns.length - 1]! : null;
  const newest = answer ?? question;
  const asked = answer?.question ?? question?.text ?? "";
  const only = (key: string): Exchange | null => confirmations.length
    ? { asked: "", answer: null, phase: "said", activity: null, confirmations, words: false, key, until: null }
    : null;

  // Older turns do not come back for a passing word, nor for listening to nothing. Once it is called anew, all of them are older.
  const fresh = newest && newest.at >= Math.max(getExchange().busySince - SLACK_MS, voice.calledAt);
  // While it only listens in case something follows, the answer stays as in silence.
  if (phase === "listening" && (voice.attending || !answer || !fresh)) {
    return { asked: voice.partial, answer: null, phase, activity: null, confirmations, words: true, key: "listening", until: null };
  }
  if (phase === "thinking" && (voice.attending || !fresh)) {
    return { asked: voice.partial, answer: null, phase, activity, confirmations, words: true, key: "thinking", until: null };
  }
  if (phase === "thinking" || phase === "speaking") {
    if (fresh) return { asked, answer, phase, activity, confirmations, words: true, key: newest.id, until: null };
    if (!voice.passing) return only("passing");
    const word: VoiceTurn = { id: "passing", role: "assistant", text: voice.passing, at: now, live: true };
    return { asked: "", answer: word, phase, activity: null, confirmations, words: true, key: word.id, until: null };
  }
  if (!fresh) return only("none");
  const working = voice.working || newest.live;
  const until = working || looking ? null : Math.max(getExchange().quietSince + holdFor(answer?.text ?? ""), lookedAt + AFTER_LOOK_MS);
  const words = closed !== newest.id && (until === null || now < until);
  if (!words) return only(newest.id);
  return { asked, answer, phase: working ? "thinking" : "said", activity, confirmations, words, key: newest.id, until };
}

/** The exchange to show, or null when there is nothing to say. Renders again when the words have stayed long enough. */
export function useExchange(): Exchange | null {
  const voice = useVoice((current) => current);
  useSyncExternalStore(subscribe, readVersion, readVersion);
  const [, expire] = useReducer((count: number) => count + 1, 0);
  const exchange = readExchange(voice);
  const until = exchange?.until ?? null;
  useEffect(() => {
    if (until === null) return;
    const timer = window.setTimeout(expire, Math.max(0, until - Date.now()) + 1);
    return () => window.clearTimeout(timer);
  }, [until]);
  return exchange;
}

/** Closes the words of an answer that is over; true when there were any. Waiting confirmations stay. */
export function closeExchange(): boolean {
  const shown = readExchange(getVoice());
  if (!shown?.words || shown.phase !== "said") return false;
  closed = shown.key;
  emit();
  return true;
}

/** The words stay while the pointer or the keyboard focus is on them. */
export function lookAtExchange(on: boolean) {
  if (looking === on) return;
  looking = on;
  if (!on) lookedAt = Date.now();
  emit();
}

let announced: string | null = null;

/** The finished answer, for a polite live region: once for each answer, also when the region is mounted again on another page. */
export function useAnnouncement(answer: VoiceTurn | null): string {
  const [text, setText] = useState("");
  const done = answer && !answer.live ? answer : null;
  const id = done?.id;
  const words = done?.text;
  useEffect(() => {
    if (id === undefined || words === undefined || id === announced) return;
    announced = id;
    setText(markdownToPlainText(words));
  }, [id, words]);
  return text;
}

/** Only for tests: forget what was closed, looked at and announced. */
export function resetExchange() {
  closed = null;
  looking = false;
  lookedAt = 0;
  announced = null;
  emit();
}
