import type { PersonaId } from "../../contract";
import { matchIntent } from "./intents";
import { withoutEcho } from "./own-voice";
import { matchWakeWord } from "./wake-word";
import { plainText, plainWords, readingsOf, tidySentence } from "./words";

/** How long after a reply the name may be left out. */
export const FOLLOW_UP_MS = 8_000;

/**
 * What a Stop applies to:
 * - "voice": only what is being said.
 * - "awaited": what is said, and the requests being waited for (or, with none, those in the background).
 * - "situational": like the Stop button. While an answer is read aloud only that; otherwise the
 *   awaited requests, or with none, those in the background.
 * - "work": all the work, even while something is read.
 *
 * Stopping agents or their runs is a request for the commander, like any other.
 */
export type StopOrder = "voice" | "awaited" | "situational" | "work";

const STOP_ORDERS: ReadonlyArray<readonly [StopOrder, readonly string[]]> = [
  ["voice", [
    "stop talking", "stop speaking", "be quiet", "quiet", "silence", "hush", "shush", "shut up",
    "enough", "thats enough", "that is enough", "that will do", "thatll do",
  ]],
  ["awaited", ["cancel", "cancel that", "cancel it", "never mind", "nevermind", "abort", "forget it", "stand down"]],
  // "Stub" is what the engine's recogniser often writes for a short "stop".
  ["situational", ["stop", "stop it", "stop that", "stub"]],
  ["work", [
    "stop working", "stop work", "stop the work", "stop all work",
    "cancel the request", "cancel my request", "cancel the requests",
    "stop everything", "cancel everything", "stop it all", "stop all of it",
  ]],
];
const STOP = new Map(STOP_ORDERS.flatMap(([order, sentences]) => sentences.map((sentence) => [sentence, order] as const)));

/** What the whole sentence orders to stop, or null: "cancel the meeting" is a request, not one of these. */
export function stopOrder(text: string): StopOrder | null {
  for (const sentence of readingsOf(text.replace(/^\s*no\b/i, ""))) {
    const order = STOP.get(sentence);
    if (order) return order;
  }
  return null;
}

/** A Stop for "everything" or "all" may be meant for the agents too, not only for what the assistant itself is doing. */
export const meansEverything = (text: string): boolean => stopOrder(text) === "work" && /\b(?:everything|all)\b/i.test(text);

export const isStopPhrase = (text: string): boolean => stopOrder(text) !== null;

/** What recognisers make of breaths, coughs and keyboards. */
const NOISE = new Set(["", "um", "uh", "er", "erm", "hmm", "hm", "mm", "mhm", "mm hmm", "oh", "ah", "huh", "you", "bye", "so", "the", "thanks for watching"]);
/** Said to people as often as to the assistant: they count only as an answer to its question. */
const NODS = new Set([
  "ok", "okay", "yes", "yeah", "yep", "yup", "no", "nope", "right", "alright", "all right", "sure", "cool", "nice", "good", "great", "fine",
  "thanks", "thank you", "thank you very much", "no thanks", "no thank you", "i see", "got it", "perfect",
]);

export type ListeningDecision =
  | { kind: "ignore" }
  | { kind: "stop" }
  /** Only the name was said: the request follows. */
  | { kind: "attention" }
  /** `named`: the name was said with it, or the button was held. Otherwise it may have been meant for somebody else. */
  | { kind: "command"; text: string; named: boolean };

interface Heard {
  text: string;
  persona: PersonaId;
  /** The name may be left out: it began within FOLLOW_UP_MS after a reply, or a person was heard over one. */
  inConversation: boolean;
  /** It began while a reply was being spoken. */
  overSpeech: boolean;
  /** What the assistant has said since it began or just before, or "". */
  spokenMeanwhile: string;
}

export interface HeardUtterance extends Heard {
  /** Push to talk: whatever was said is meant for the assistant. */
  held: boolean;
  /** The assistant's last words were a question. */
  expectsAnswer: boolean;
  /** Speech is playing or a reply is awaited, so there is something to stop. */
  busy: boolean;
  /** Too loud to be an echo. */
  loud: boolean;
}

/** The part of `text` that the assistant did not say itself, or "". */
function operatorsWords(text: string, { persona, overSpeech, spokenMeanwhile }: Heard): string {
  const count = (words: string) => plainWords(words).length;
  // After the last word only its echo in the room is left. An answer may well repeat the question.
  if (!spokenMeanwhile || isStopPhrase(text) || (!overSpeech && count(text) > 2)) return text;
  const rest = withoutEcho(text, spokenMeanwhile);
  if (rest === text || matchWakeWord(rest, persona, overSpeech)) return rest;
  // Anywhere in an echo, a "stop" that is not the beginning of its own "stopped" is the operator's.
  const own = plainWords(spokenMeanwhile);
  const order = plainWords(text).find((word) => STOP.has(word) && !own.some((spoken) => spoken.startsWith(word)));
  // One or two words behind an echo are more of it, misheard.
  return order ?? (count(rest) > 2 ? rest : "");
}

export function decideUtterance(heard: HeardUtterance): ListeningDecision {
  const { persona, held, inConversation, overSpeech } = heard;
  const said = held ? heard.text : operatorsWords(heard.text, heard);
  const wake = matchWakeWord(said, persona, overSpeech);
  const command = wake ? wake.command : tidySentence(said);
  if (wake && !command) return { kind: "attention" };
  // "Never mind" is an answer to a question, too.
  if (isStopPhrase(command)) return heard.busy || held || wake || (inConversation && heard.expectsAnswer) ? { kind: "stop" } : { kind: "ignore" };

  const plain = plainText(command);
  if (NOISE.has(plain)) return { kind: "ignore" };
  const isNod = NODS.has(plain);
  // A single word thrown in over a reply is nearly always "stop", however it was understood.
  if (overSpeech && (wake || inConversation || heard.loud) && !isNod && !plain.includes(" ") && !matchIntent(command)) return { kind: "stop" };
  if (!held && !wake && (!inConversation || (isNod && !heard.expectsAnswer))) return { kind: "ignore" };
  return { kind: "command", text: command, named: held || wake !== null };
}

export interface PartialReading {
  /** The operator's own words so far, or "" while they may be somebody else's. */
  shown: string;
  /** Reason enough for the assistant to stop talking. */
  interrupts: boolean;
}

/** What can be told of an utterance that is still going on. */
export function readPartial(heard: Heard): PartialReading {
  const { text, spokenMeanwhile } = heard;
  const said = operatorsWords(text, heard);
  const isCalled = matchWakeWord(said, heard.persona, heard.overSpeech) !== null;
  // The last word may be half of one, and then it is like nothing the assistant said.
  const certain = spokenMeanwhile ? operatorsWords(text.replace(/\s*\S+\s*$/, ""), heard) : text;
  const isAnswer = heard.inConversation && certain !== "";
  return {
    shown: isCalled || isAnswer ? tidySentence(said) : "",
    interrupts: isCalled || isStopPhrase(said) || (isAnswer && plainWords(certain).length > 1 && !NOISE.has(plainText(certain))),
  };
}

/** A quieter microphone hears the room rather than a voice. */
export const VOICE_LEVEL = 0.3;
/** Echo cancellation does not let the assistant's own voice through as loud as this. */
export const LOUD_LEVEL = 0.6;

/**
 * Speech output is turned down as soon as a voice is heard over it. Counts the
 * microphone levels since then that are a person's: those stay about as loud as
 * `before`, while an echo fades with the output.
 */
export const levelsOverEcho = (levels: readonly number[], before: number): number =>
  levels.filter((level) => level >= Math.max(VOICE_LEVEL, before - 0.25)).length;
