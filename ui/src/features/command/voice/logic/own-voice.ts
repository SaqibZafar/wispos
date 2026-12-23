import { withinOneEdit } from "./wake-word";
import { splitWords, type Word } from "./words";

const SMALL = ("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen"
  + " eighteen nineteen").split(" ");
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const SCALES: Record<string, number> = { hundred: 100, thousand: 1_000, million: 1_000_000, billion: 1_000_000_000 };
/** On screen these are signs, or not there at all. */
const UNITS = new Set(["dollar", "dollars", "cent", "cents", "pound", "pounds", "pence", "euro", "euros", "percent", "point"]);

/**
 * The words of a text with its numbers in digits, because the recogniser hears
 * "$218.40" as "two hundred eighteen dollars forty".
 */
export function comparableWords(text: string): Word[] {
  const result: Word[] = [];
  /** The number that is being put together, and the size of its last word: 1, 10, or 100 and more. */
  let number: { word: Word; thousands: number; rest: number; last: number } | null = null;
  for (const word of splitWords(text)) {
    const { plain } = word;
    const scale = SCALES[plain] ?? 0;
    const tens = (TENS.indexOf(plain) + 2) * 10;
    const value = tens >= 20 ? tens : SMALL.indexOf(plain);

    if (!scale && value < 0) {
      if (plain === "and" && number && number.last >= 100) continue;
      number = null;
      if (UNITS.has(plain)) continue;
      const previous = result[result.length - 1];
      if (previous && /^\d{3}$/.test(plain) && /^\d+$/.test(previous.plain) && text.slice(previous.end, word.start) === ",") {
        previous.plain += plain;
        previous.end = word.end;
      } else result.push({ ...word, plain: plain.replace(/^0+(?=\d)/, "") });
      continue;
    }

    const joins = number && (scale
      ? scale > 100 || number.last < 100
      : number.last >= 100 || (number.last === 10 && value > 0 && value < 10));
    if (!number || !joins) {
      number = { word: { ...word }, thousands: 0, rest: 0, last: 1 };
      result.push(number.word);
    }
    if (scale > 100) {
      number.thousands += (number.rest || 1) * scale;
      number.rest = 0;
    } else number.rest = scale ? (number.rest || 1) * scale : number.rest + value;
    number.last = scale || (value >= 20 ? 10 : 1);
    number.word.plain = String(number.thousands + number.rest);
    number.word.end = word.end;
  }
  return result;
}

/** The same word, perhaps misheard or not finished: "runny" and "runn" for "running". */
const isLike = (a: string, b: string) => withinOneEdit(a, b) || (a.length > 2 && a.slice(0, 3) === b.slice(0, 3));

/**
 * What was heard without the assistant's own words, which echo cancellation can
 * let through. An echo starts with the speech and the operator joins in later,
 * so it is the beginning that goes. Returns "" for nothing but an echo.
 */
export function withoutEcho(heard: string, spoken: string): string {
  const words = comparableWords(heard);
  const own = comparableWords(spoken).map(({ plain }) => plain);
  if (!words.length || !own.length) return heard;
  if (words.length === 1) return own.includes(words[0]!.plain) ? "" : heard;

  const pairs = new Set(own.slice(1).map((word, index) => `${own[index]} ${word}`));
  const known = words.map(({ plain }, index) => pairs.has(`${words[index - 1]?.plain} ${plain}`) || pairs.has(`${plain} ${words[index + 1]?.plain}`));
  const count = known.filter(Boolean).length;
  const end = known.lastIndexOf(true) + 1;
  // Two words in common are chance, unless hardly anything else was said.
  if (count < 3) return count / words.length > 0.5 ? "" : heard;
  if (count / end <= 0.5) return heard;

  const rest = words.slice(end);
  const position = own.findIndex((word, index) => own[index - 1] === words[end - 2]!.plain && word === words[end - 1]!.plain);
  const next = own.slice(position + 1, position + 3 + rest.length);
  const misheard = rest.filter(({ plain }) => next.some((word) => isLike(word, plain))).length;
  return misheard / rest.length > 0.5 ? "" : heard.slice(rest[0]?.start ?? heard.length);
}
