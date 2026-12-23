export interface Word {
  /** Lower case, without apostrophes: "What's" is "whats". */
  plain: string;
  start: number;
  end: number;
  possessive: boolean;
}

const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu;

export function splitWords(text: string): Word[] {
  return Array.from(text.matchAll(WORD), (match) => ({
    plain: match[0].toLowerCase().replace(/['’]/g, ""),
    start: match.index,
    end: match.index + match[0].length,
    possessive: /['’]s$/i.test(match[0]),
  }));
}

/** The words alone, so a sentence can be compared whatever its case or punctuation. */
export const plainWords = (text: string): string[] => splitWords(text).map((word) => word.plain);
export const plainText = (text: string): string => plainWords(text).join(" ");

/** Trims the separators left behind when a name is cut out of a sentence. */
export function tidySentence(text: string): string {
  const trimmed = text
    .replace(/\s+/g, " ")
    // The apostrophe is what is left of "Jarvis' status report".
    .replace(/^(?:['’](?=\s)|[\s,.;:!?…—–-])+/, "")
    .replace(/[\s,;:—–-]+$/, "");
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

const POLITE_START = /^(?:please|kindly|just|now|ok|okay|so|and|then|hey|um|uh|right|alright|well|wait|actually|(?:can|could|would|will) you|i would like(?: you)? to|id like(?: you)? to|i want(?: you)? to|i need(?: you)? to|lets|let us|go ahead and) /;
const POLITE_END = / (?:please|now|thanks|thank you|for me|right now|again|sir|then|if you (?:can|could|would|will|please)|uh|um|huh)$/;

export const withoutPoliteEnd = (plain: string): string => plain.replace(POLITE_END, "");

/**
 * The plain sentence as said, then with the politeness around it taken off
 * step by step. "Anything for me" must still be there in full: it means
 * something else without its end.
 */
export function readingsOf(text: string): string[] {
  const readings = [plainText(text)];
  for (;;) {
    const last = readings[readings.length - 1]!;
    const shorter = last.replace(POLITE_START, "");
    const next = shorter === last ? withoutPoliteEnd(last) : shorter;
    if (next === last) return readings;
    readings.push(next);
  }
}
