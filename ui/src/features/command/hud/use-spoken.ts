import { useEffect, useReducer } from "react";
import { markdownToPlainText } from "@/lib/markdown-plain-text";
import type { VoiceTurn } from "../contract";
import { getExchange, useVoice } from "./voice-store";

/** A reply stays readable for a while after it was spoken. */
const REPLY_HOLD_MS = 12_000;
/** A turn is written down just before the phase changes. */
const SLACK_MS = 2_000;
const NO_TURNS: readonly VoiceTurn[] = [];

interface Spoken {
  who: "operator" | "assistant";
  /** Empty while listening before the first word. */
  text: string;
  phase: "listening" | "thinking" | "speaking" | "said";
  turn?: string;
}

/** The one line of the conversation that matters right now, or null when nobody is talking. */
export function useSpoken(): Spoken | null {
  const phase = useVoice((voice) => voice?.phase ?? "idle");
  const partial = useVoice((voice) => voice?.partial ?? "");
  const turns = useVoice((voice) => voice?.turns ?? NO_TURNS);
  const last = turns[turns.length - 1];
  const { busySince, quietSince } = getExchange();
  const until = last?.role === "assistant" && !last.live && phase === "idle" ? Math.max(last.at, quietSince) + REPLY_HOLD_MS : 0;

  const [, expire] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    const left = until - Date.now();
    if (left <= 0) return;
    const timer = window.setTimeout(expire, left);
    return () => window.clearTimeout(timer);
  }, [until]);

  if (phase === "listening") return { who: "operator", text: partial, phase };
  if (phase === "idle") return last && Date.now() < until ? { who: "assistant", text: markdownToPlainText(last.text), phase: "said", turn: last.id } : null;
  if (last && last.at >= busySince - SLACK_MS) {
    return { who: last.role, text: last.role === "assistant" ? markdownToPlainText(last.text) : last.text, phase };
  }
  // Only older turns: either new words are being recognized, or a passing word is said that is not written down.
  return phase === "thinking" ? { who: "operator", text: partial, phase } : null;
}
