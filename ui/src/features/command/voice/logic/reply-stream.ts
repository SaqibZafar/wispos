import type { TranscriptEntry } from "@/adapters";
import { planReply, speechSentences, type SpokenLedger } from "./speech-text";

/** One message of a run that is still going. */
export interface ReplySegment {
  text: string;
  /** Nothing will be added to it. */
  closed: boolean;
  /** The provider marked it as the answer, not as a remark along the way. */
  final: boolean;
}

/** The agent's messages in a run's transcript, in order. Its thinking and its tools are not for the operator. */
export function replySegments(entries: readonly TranscriptEntry[]): ReplySegment[] {
  const segments: Array<ReplySegment & { itemId?: string }> = [];
  let last: (typeof segments)[number] | undefined;
  for (const entry of entries) {
    if (entry.kind === "tool_call" || entry.kind === "result" || entry.kind === "run_result" || entry.kind === "run_terminal") {
      if (last) last.closed = true;
      continue;
    }
    if (entry.kind !== "assistant") continue;
    const { itemId, delta = false } = entry;
    const known = itemId ? segments.find((segment) => segment.itemId === itemId) : delta && last && !last.closed && !last.itemId ? last : undefined;
    if (known) {
      // Pieces add up; a message sent whole replaces the pieces it was announced with.
      known.text = delta ? known.text + entry.text : entry.text;
      known.closed = !delta;
      known.final ||= entry.channel === "final";
      continue;
    }
    if (last) last.closed = true;
    last = { text: entry.text, closed: !delta, final: entry.channel === "final", ...(itemId ? { itemId } : {}) };
    segments.push(last);
  }
  return segments.filter((segment) => segment.text.trim()).map(({ text, closed, final }) => ({ text, closed, final }));
}

/** Agents comment on every step. Hearing the first remark is reassuring, hearing all of them is not. */
const REMARK_GAP_MS = 15_000;
/** A message this long is an answer whatever it is marked as. */
const ANSWER_SENTENCES = 3;

export interface RemarkPace {
  spoken: number;
  lastAt: number;
}

/**
 * What can be said already of a reply that is still being written: the newest
 * message, once it is the answer or enough time has passed since the last remark.
 */
export function speakWhileWriting(segments: readonly ReplySegment[], ledger: SpokenLedger, pace: RemarkPace, now: number): string[] {
  const newest = segments[segments.length - 1];
  if (!newest) return [];
  const sentences = speechSentences(newest.text, newest.closed);
  const begun = sentences.some((sentence) => ledger.has(sentence));
  const due = pace.spoken === 0 || now - pace.lastAt >= REMARK_GAP_MS * pace.spoken;
  if (!newest.final && !begun && !due && sentences.length < ANSWER_SENTENCES) return [];
  const { speak } = planReply(sentences, ledger, false);
  if (speak.length && !begun) {
    pace.spoken += 1;
    pace.lastAt = now;
  }
  return speak;
}
