import { PERSONA_IDS, PERSONAS, type PersonaId } from "../../contract";
import { splitWords, tidySentence, type Word } from "./words";

export interface WakeWordMatch {
  /** What was asked, without the name. Empty when only the name was said. */
  command: string;
}

/** What the engine's recogniser was seen to write, for fifteen voices, that is more than one letter off or too short to compare. */
const HEARD_AS: Record<PersonaId, readonly string[]> = {
  wisp: ["whisper", "wisper", "whispers", "wispers", "wesp", "wisb", "whisb", "wism", "wis", "wsp"],
  ultron: ["old ron", "oldron"],
};
/** The app's own name calls the assistant too, but only after a "hey": "WispOS is open" is about the app. */
const APP_NAME = ["wispos", "wisp os"];
/** A short name said on its own is often written with an ending it does not have: "Wispen", "Hey Wisbern", "He whispered". */
const HEARD_ALONE: Partial<Record<PersonaId, RegExp>> = { wisp: /^wh?i(?:s(?:[pb].*)?)?$/ };
/** Ordinary words as well, so at the end of a sentence they mean what they say. */
const ORDINARY = new Set(["whisper", "whispers"]);

/** Words people put before a name when they address someone. */
const OPENERS = new Set([
  "hey", "hay", "hi", "ok", "okay", "yo", "oh", "ah", "um", "uh", "so", "well", "right", "alright", "now", "please", "and", "but",
  // "Hey" in a hurry.
  "he",
]);
/** The same, but worth answering when nothing else was said. */
const GREETINGS = new Set(["hello", "hullo", "good", "morning", "afternoon", "evening"]);
const MAX_OPENERS = 4;

/** "I was talking to Wisp" is about the assistant, not to it. */
const ABOUT = new Set([
  "a", "about", "an", "and", "ask", "asked", "by", "call", "called", "for", "from", "her", "him", "his", "is", "like",
  "met", "my", "named", "of", "or", "our", "saw", "see", "tell", "that", "the", "their", "to", "told", "use", "using", "was", "with", "your",
]);

/** At most one letter added, dropped, changed or swapped with its neighbour. */
export function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let from = 0;
  while (from < a.length && a[from] === b[from]) from += 1;
  let fromEnd = 0;
  while (fromEnd < Math.min(a.length, b.length) - from && a[a.length - 1 - fromEnd] === b[b.length - 1 - fromEnd]) fromEnd += 1;
  const restA = a.slice(from, a.length - fromEnd);
  const restB = b.slice(from, b.length - fromEnd);
  if (restA.length <= 1 && restB.length <= 1) return true;
  return restA.length === 2 && restB.length === 2 && restA[0] === restB[1] && restA[1] === restB[0];
}

/** How many words from `index` make up one of `names`, or 0. A slip of one letter is allowed in those that are also in `fuzzy`. */
function nameLength(words: readonly Word[], index: number, names: readonly string[], fuzzy: readonly string[] = []): number {
  const word = words[index];
  const next = words[index + 1];
  if (!word) return 0;
  let first = word.plain;
  if (word.possessive) {
    // "Ultron, status report" run together is written "Ultron's status report".
    if (!fuzzy.length || !next?.plain.startsWith("s")) return 0;
    first = first.slice(0, -1);
  }
  for (const name of names) {
    const parts = name.split(" ");
    if (parts.every((part, offset) => (offset ? words[index + offset]?.plain : first) === part)) return parts.length;
  }
  const near = (heard: string) => heard.length >= 5 && fuzzy.some((name) => withinOneEdit(heard, name.replaceAll(" ", "")));
  if (near(first)) return 1;
  // Speech recognition sometimes splits an unusual name: "ul tron". "A wisp" is not one.
  return next && !next.possessive && !names.includes(first) && !names.includes(next.plain) && near(first + next.plain) ? 2 : 0;
}

/** The persona that goes by this name, however the recogniser spelt it. */
export function personaCalled(name: string): PersonaId | null {
  const words = splitWords(name);
  return PERSONA_IDS.find((id) => {
    const { wakeWords } = PERSONAS[id];
    return words.length > 0 && nameLength(words, 0, [...wakeWords, ...HEARD_AS[id]], wakeWords) === words.length;
  }) ?? null;
}

/**
 * Decides whether a sentence is addressed to the persona and what it asks.
 * A mishearing of the name counts only as the first or the last thing said;
 * anywhere else the name must be exact and set off the way a spoken address is.
 *
 * `overSpeech`: it was said over a reply. Scraps of that reply may come before
 * the name, so what follows it counts wherever it stands.
 */
export function matchWakeWord(text: string, persona: PersonaId, overSpeech = false): WakeWordMatch | null {
  const names = PERSONAS[persona].wakeWords;
  const spellings = [...names, ...HEARD_AS[persona]];
  const words = splitWords(text);

  let openers = 0;
  while (openers < Math.min(words.length, MAX_OPENERS)) {
    const { plain } = words[openers]!;
    if (!OPENERS.has(plain) && !GREETINGS.has(plain)) break;
    openers += 1;
  }
  if (words.length === openers + 1 && HEARD_ALONE[persona]?.test(words[openers]!.plain)) {
    const greeting = words.slice(0, openers).some((word) => GREETINGS.has(word.plain));
    return { command: greeting ? tidySentence(text.slice(0, words[openers]!.start)) : "" };
  }
  for (let index = 0; index <= openers; index += 1) {
    let length = nameLength(words, index, index && persona === "wisp" ? [...APP_NAME, ...spellings] : spellings, names);
    if (!length) continue;
    // "Wisp, Wisp, are you there?"
    for (let repeat = length; repeat; length += repeat) repeat = nameLength(words, index + length, names);
    const command = tidySentence(text.slice(words[index + length - 1]!.end));
    if (command) return { command };
    const greeting = words.slice(0, index).some((word) => GREETINGS.has(word.plain));
    return { command: greeting ? tidySentence(text.slice(0, words[index]!.start)) : "" };
  }

  for (let index = openers + 1; index < words.length; index += 1) {
    const ownName = ORDINARY.has(words[index]!.plain) ? 0 : nameLength(words, index, spellings, names);
    const endsWithName = index + ownName === words.length;
    if (overSpeech && ownName && !endsWithName) return { command: tidySentence(text.slice(words[index + ownName - 1]!.end)) };
    const length = endsWithName ? ownName : nameLength(words, index, names);
    if (!length) continue;
    const previous = words[index - 1]!;
    const lastOfName = words[index + length - 1]!;
    const following = words[index + length];
    const gapBefore = text.slice(previous.end, words[index]!.start);
    const gapAfter = text.slice(lastOfName.end, following?.start ?? text.length);
    const before = text.slice(0, previous.end);
    const after = text.slice(lastOfName.end);

    if (/[.!?…]/.test(gapBefore)) return { command: tidySentence(following ? after : before + gapBefore) };
    const setOff = /[,;:—–-]/.test(gapBefore);
    if (setOff && following && /[,;:.!?…—–-]/.test(gapAfter)) {
      return { command: tidySentence(`${before}, ${after.replace(/^[\s,;:.!?…—–-]+/, "")}`) };
    }
    if (!following && (setOff || (endsWithName && !ABOUT.has(previous.plain)))) {
      return { command: tidySentence(before + gapAfter.trim()) };
    }
  }
  return null;
}
