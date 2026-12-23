// Rewrites text the way it is said: numbers, money, dates, units, symbols and
// abbreviations become words. How those words sound is up to phonemes.mjs.

const SMALL = ("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen"
  + " sixteen seventeen eighteen nineteen").split(" ");
const TENS = "- - twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const SCALES = [[1e12, "trillion"], [1e9, "billion"], [1e6, "million"], [1e3, "thousand"]];
const ORDINALS = { one: "first", two: "second", three: "third", five: "fifth", eight: "eighth", nine: "ninth", twelve: "twelfth" };
const MONTHS = "January February March April May June July August September October November December".split(" ");

export function cardinal(value) {
  if (value < 20) return SMALL[value];
  if (value < 100) return TENS[Math.floor(value / 10)] + (value % 10 ? ` ${SMALL[value % 10]}` : "");
  if (value < 1000) return `${SMALL[Math.floor(value / 100)]} hundred${value % 100 ? ` and ${cardinal(value % 100)}` : ""}`;
  const [size, name] = SCALES.find(([scale]) => value >= scale);
  const rest = value % size;
  return `${cardinal(Math.floor(value / size))} ${name}${rest ? `${rest < 100 ? " and" : ""} ${cardinal(rest)}` : ""}`;
}

export function ordinal(value) {
  return cardinal(value).replace(/[a-z]+$/, (word) => ORDINALS[word] ?? (word.endsWith("y") ? `${word.slice(0, -1)}ieth` : `${word}th`));
}

const digits = (text) => Array.from(text, (digit) => SMALL[digit]).join(" ");

export function year(value) {
  const century = Math.floor(value / 100);
  const rest = value % 100;
  if (century % 10 === 0 && rest < 10) return cardinal(value);
  return `${cardinal(century)} ${rest === 0 ? "hundred" : rest < 10 ? `oh ${SMALL[rest]}` : cardinal(rest)}`;
}

/** "1,234.05": thousands separators and decimals. Codes such as "007" are read digit by digit. */
function number(text) {
  const [whole, fraction] = text.replaceAll(",", "").split(".");
  // Long ones without separators are references, not amounts.
  const isCode = /^0\d/.test(whole) || whole.length > 15 || (whole.length > 6 && !text.includes(",") && !whole.endsWith("000"));
  const words = isCode ? digits(whole) : cardinal(Number(whole));
  return fraction ? `${words} point ${digits(fraction)}` : words;
}

const N = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?`;
const isOne = (text) => Number(text) === 1;

// ------------------------------------------------------------------ money

const CURRENCIES = { "£": ["pound", "pence"], $: ["dollar", "cent"], "€": ["euro", "cent"], "¥": ["yen"], "₹": ["rupee", "paisa"], "₨": ["rupee", "paisa"] };
const CODES = { GBP: "£", USD: "$", EUR: "€", JPY: "¥", INR: "₹", PKR: "₨", RS: "₨" };
const MULTIPLES = { k: "thousand", thousand: "thousand", m: "million", mn: "million", million: "million", b: "billion", bn: "billion", billion: "billion", t: "trillion", tn: "trillion", trillion: "trillion" };
const MULTIPLE = "(?:\\s?(k|m|mn|b|bn|t|tn|thousand|million|billion|trillion)(?![\\p{L}\\d]))?";

function money(sign, amount, multiple) {
  const [unit, part] = CURRENCIES[sign] ?? CURRENCIES[CODES[sign.replace(".", "").toUpperCase()]];
  const units = unit === "yen" ? unit : `${unit}s`;
  if (multiple) return `${number(amount)} ${MULTIPLES[multiple.toLowerCase()]} ${units}`;
  const [whole, small] = amount.replaceAll(",", "").split(".");
  if (!part || small?.length !== 2) return `${number(amount)} ${isOne(amount) ? unit : units}`;
  const cents = Number(small);
  if (Number(whole) === 0 && cents) return `${cardinal(cents)} ${part === "cent" && cents > 1 ? "cents" : part}`;
  return `${cardinal(Number(whole))} ${isOne(whole) ? unit : units}${cents ? ` ${cardinal(cents)}` : ""}`;
}

// ------------------------------------------------------------------ dates and times

const MONTH = `(${MONTHS.map((month) => (month === "May" ? month : `${month.slice(0, 3)}(?:${month.slice(3)}|${month === "September" ? "t" : ""})`)).join("|")})(?!\\p{L})\\.?`;
const monthName = (text) => MONTHS.find((month) => month.startsWith(text.slice(0, 3)));

function date(day, month, yearText) {
  if (!(day >= 1 && day <= 31 && month >= 1 && month <= 12)) return null;
  const full = yearText && (yearText.length === 2 ? 2000 + Number(yearText) : Number(yearText));
  return `the ${ordinal(Number(day))} of ${MONTHS[month - 1]}${full ? ` ${year(full)}` : ""}`;
}

function time(hour, minute, half) {
  const h = Number(hour);
  const m = Number(minute ?? 0);
  if (half) return `${cardinal(h)}${m ? ` ${m < 10 ? "oh " : ""}${cardinal(m)}` : ""} ${half.toUpperCase()}M`;
  if (!m) return h === 0 ? "midnight" : h > 12 ? `${cardinal(h)} hundred` : `${cardinal(h)} o'clock`;
  return `${cardinal(h)} ${m < 10 ? "oh " : ""}${cardinal(m)}`;
}

// ------------------------------------------------------------------ units

/** After a number. Most one-letter units only count when they touch the number. */
const UNITS = {
  ns: "nanosecond", "µs": "microsecond", us: "microsecond", ms: "millisecond", sec: "second", secs: "second", min: "minute", mins: "minute", hr: "hour", hrs: "hour",
  s: "second", m: "minute", h: "hour", d: "day",
  KB: "kilobyte", kB: "kilobyte", MB: "megabyte", GB: "gigabyte", TB: "terabyte", KiB: "kibibyte", MiB: "mebibyte", GiB: "gibibyte", TiB: "tebibyte",
  kbps: "kilobit per second", Mbps: "megabit per second", Gbps: "gigabit per second", "MB/s": "megabyte per second", "GB/s": "gigabyte per second",
  Hz: "hertz", kHz: "kilohertz", MHz: "megahertz", GHz: "gigahertz", W: "watt", kW: "kilowatt", kWh: "kilowatt hour", V: "volt", mAh: "milliamp hour", dB: "decibel",
  mm: "millimetre", cm: "centimetre", km: "kilometre", kg: "kilogram", mg: "milligram", mph: "mile per hour", "km/h": "kilometre per hour",
  fps: "frame per second", rpm: "revolution per minute", px: "pixel", "tok/s": "token per second",
  "°C": "degree Celsius", "°F": "degree Fahrenheit", "°": "degree",
  k: "thousand", K: "thousand", M: "million", mn: "million", B: "billion", bn: "billion", T: "trillion", x: "times",
};
const UNCHANGED = /^(?:thousand|million|billion|trillion|times)$|hertz$/;
const plural = (unit) => (UNCHANGED.test(unit) ? unit : unit.replace(/^(degree|\w+(?= per ))|\w+$/, (word) => `${word}s`));
const unitsWith = (test) => Object.keys(UNITS).filter(test).sort((one, two) => two.length - one.length).join("|");
const mustTouch = (unit) => /^[^\Wsh]$/.test(unit);

// ------------------------------------------------------------------ the rest of a sentence

/** For short forms that may end a sentence: their full stop then counts twice. */
const mayEnd = (word) => (match, at, text) => word + (match.endsWith(".") && /^(?:\s+\p{Lu}|["'”’)\]]*\s*$)/u.test(text.slice(at + match.length)) ? "." : "");

const SHORT_FORMS = [
  [/\be\.\s?g\.,?/gi, "for example,"], [/\bi\.\s?e\.,?/gi, "that is,"], [/\betc\b\.?/gi, mayEnd("et cetera")], [/\bvs\b\.?/gi, "versus"], [/\bapprox\b\.?/gi, "approximately"],
  [/\bMr\b\.?/g, "Mister"], [/\bMrs\b\.?/g, "Missus"], [/\bMs\b\.?(?=\s\p{Lu})/gu, "Miz"], [/\bDr\b\.?(?=\s\p{Lu})/gu, "Doctor"], [/\bProf\b\.?(?=\s\p{Lu})/gu, "Professor"],
  [/\bSt\.(?=\s\p{Lu})/gu, "Saint"], [/\bNo\.\s?(?=\d)/g, "number "], [/\bLtd\b\.?/g, mayEnd("Limited")], [/\bInc\b\.?/g, mayEnd("Incorporated")], [/\bCorp\b\.?/g, mayEnd("Corporation")],
  [/\bdept\b\.?/gi, "department"], [/\bmax\./gi, "maximum"], [/\bmin\.(?=\s\p{Ll})/gu, "minimum"], [/\bw\/o\b/g, "without"], [/\bw\/(?=\s)/g, "with"],
  [/\bn\/a\b/gi, "not applicable"], [/\btl;dr\b/gi, "in short"],
  // "U.S.", "a.m.": letters with stops between them. An initial, as in "J. Smith".
  [/\b([ap])\.\s?m\./gi, (match, half, at, text) => mayEnd(`${half.toUpperCase()}M`)(match, at, text)],
  [/\b(?:\p{L}\.){2,}/gu, (letters, at, text) => letters.replaceAll(".", "").toUpperCase() + (/\S/.test(text.slice(at + letters.length)) ? "" : ".")],
  [/\b([A-HJ-Z])\.(?=\s\p{Lu})/gu, "$1"],
];

const FRACTIONS = {
  "1/2": "one half", "1/3": "one third", "2/3": "two thirds", "1/4": "one quarter", "3/4": "three quarters", "24/7": "twenty four seven", "50/50": "fifty fifty",
};
const VULGAR = { "½": "a half", "⅓": "a third", "⅔": "two thirds", "¼": "a quarter", "¾": "three quarters" };

const YEAR_CUE = new RegExp(`(?:${MONTHS.join("|")}|since|until|before|after|during|by|year|early|late|spring|summer|autumn|winter|Q ?[1-4])\\s+$`, "i");
const NOT_COUNTED = /^\s*(?:$|[^\s\p{Ll}]|(?:we|the|and|to|was|is|it|there|they|you|a|for|with|but|or|as|has|had|will|when|that)\b)/u;

const decade = (words) => `${words.replace(/y$/, "ie")}s`;

function plainNumber(text, at, sentence) {
  if (/^(?:19|20)\d\d$/.test(text) && (YEAR_CUE.test(sentence.slice(0, at)) || NOT_COUNTED.test(sentence.slice(at + text.length)))) return year(Number(text));
  return number(text);
}

/** In order: each step may rely on what the ones before it have already turned into words. */
const REWRITES = [
  // Marks that carry no words of their own.
  [/[™®©]/g, ""],
  [/(\d)?\s?([½⅓⅔¼¾])/g, (_match, whole, sign) => (whole ? `${whole} and ${VULGAR[sign]}` : VULGAR[sign])],
  [/\s*(?:→|⇒|➡|->|=>)\s*/g, " to "],
  [/\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u200D\uFE0F\u20E3\u{1F3FB}-\u{1F3FF}]/gu, " "],
  [/^[ \t]*(?:[-*+•]|\d{1,3}[.)]|#{1,6})[ \t]+/gm, ""],
  [/([^\s.!?:;,])[ \t]*\n+/g, "$1. "],
  [/\[([^\]]+)\]\([^)\s]*\)/g, "$1"],
  // Addresses, names of files and other identifiers.
  [/\bhttps?:\/\/(?:www\.)?([^\s/?#)\]]+)[^\s)\]]*?(?=[.,;:!?]*(?:[\s)\]]|$))/gi, "$1"],
  [/(?<=[\p{L}\d])@(?=[\p{L}\d])/gu, " at "],
  [/\b(\p{Lu}\p{L}+)\.js\b/gu, "$1 JS"],
  [/\b([CF])#(?![\p{L}\d])/gu, "$1 sharp"],
  ...SHORT_FORMS,
  [/(?<=[\p{L}\d_])\.(?=\p{Ll}{2})/gu, " dot "],
  [/\b(?=[\da-f]*\d)(?=[\da-f]*[a-f])([\da-f]{4})[\da-f]{3,36}\b(?:-[\da-f]{4,12}){0,4}/g, (_match, start) => Array.from(start.toUpperCase()).join(" ")],
  // Dates and times.
  [/\b(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)?(?![\d-])/g, (match, y, m, d, hour, minute) => {
    const day = date(d, m, y);
    return day ? day + (hour ? ` at ${time(hour, minute)}` : "") : match;
  }],
  [/\b(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/g, (match, d, m, y) => date(d, m, y) ?? date(m, d, y) ?? match],
  [new RegExp(`\\b(?:the )?(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ${MONTH}(?:,? (\\d{4})\\b)?`, "gu"), (match, d, month, y) => date(d, MONTHS.indexOf(monthName(month)) + 1, y) ?? match],
  [new RegExp(`${MONTH} (?:the )?(\\d{1,2})(?:st|nd|rd|th)?(?![\\d:.,%]\\d|\\d)(?:,? (\\d{4})\\b)?`, "gu"), (_match, month, d, y) =>
    `${monthName(month)} the ${ordinal(Number(d))}${y ? `, ${year(Number(y))}` : ""}`],
  [new RegExp(`${MONTH}(?= \\d{4})`, "gu"), (_match, month) => monthName(month)],
  [/(?<=\d)\s?[-–]\s?(?=\d?\d:\d\d)/g, " to "],
  [/(?<![\d:.])([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?(?!\d|:\d)(?:\s?([ap])m\b)?/gi, (_match, hour, minute, half) => time(hour, minute, half)],
  [/\b(1[0-2]|[1-9])\s?([ap])m\b/gi, (_match, hour, half) => time(hour, null, half)],
  // What numbers hang on to.
  [/(^|[\s(])#(?=\d)/g, "$1number "],
  [/(^|[\s(])[-−](?=[\d£$€¥₹₨])/g, "$1minus "],
  [/(^|[\s(])\+(?=[\d£$€¥₹₨])/g, "$1plus "],
  [/(^|[\s(])[~≈]\s?(?=[\d£$€¥₹₨])/g, "$1about "],
  [/\s*>=?\s*(?=[\d£$€¥₹₨])/g, (sign) => (sign.includes("=") ? " at least " : " more than ")],
  [/\s*<=?\s*(?=[\d£$€¥₹₨])/g, (sign) => (sign.includes("=") ? " at most " : " less than ")],
  // Money.
  [new RegExp(`([£$€¥₹₨])(${N})\\s?[-–]\\s?\\1?(?=\\d)`, "gu"), "$2 to $1"],
  [new RegExp(`(?:\\b(?:US|CA|AU))?([£$€¥₹₨])\\s?(${N})${MULTIPLE}`, "giu"), (_match, sign, amount, multiple) => money(sign, amount, multiple)],
  [new RegExp(`\\b(GBP|USD|EUR|JPY|INR|PKR|Rs\\.?)\\s?(${N})${MULTIPLE}`, "giu"), (_match, code, amount, multiple) => money(code, amount, multiple)],
  [new RegExp(`\\b(${N})${MULTIPLE}\\s?(GBP|USD|EUR|JPY|INR|PKR)\\b`, "giu"), (_match, amount, multiple, code) => money(code, amount, multiple)],
  // Versions, addresses, codes.
  [/\b(?:version )?v?(\d+(?:\.\d+){2,})\b/gi, (match, parts) => (/^v/i.test(match) ? "version " : "") + parts.split(".").map(number).join(parts.split(".").length === 4 ? " dot " : " point ")],
  [/\b(?:version v?|v)(\d+)(?:\.(\d+))?\b/gi, (_match, major, minor) => `version ${number(major)}${minor ? ` point ${number(minor)}` : ""}`],
  [/\b(error|status|code|http)(:? )(\d)0([1-9])\b/gi, (_match, word, gap, first, last) => `${word}${gap}${SMALL[first]} oh ${SMALL[last]}`],
  // Quantities.
  [/\b((?:1[1-9]|20)\d0)s\b/g, (_match, value) => decade(year(Number(value)))],
  [/\b(the|his|her|their|my|early|mid|late)([ -])(\d0)s\b/g, (_match, word, gap, value) => word + gap + decade(cardinal(Number(value)))],
  [/\s?\/\s?(?=(?:second|minute|hour|day|week|month|year|user|seat|person|request|call|token|run|agent)\b)/g, " per "],
  [new RegExp(`(?<![\\p{L}\\d.,-])(${N})\\s?[-–—]\\s?(?=(${N}))`, "gu"), (match, from, to) => (Number(from.replaceAll(",", "")) < Number(to.replaceAll(",", "")) ? `${from} to ` : match)],
  [new RegExp(`(${N})\\s?[x×]\\s?(?=\\d)`, "g"), "$1 by "],
  [new RegExp(`(?<![\\p{L}\\d])(${N})(?:(${unitsWith(mustTouch)})|\\s?(${unitsWith((unit) => !mustTouch(unit))}))(?![\\p{L}\\d])`, "gu"), (_match, amount, letter, unit) => {
    const name = UNITS[letter ?? unit];
    return `${number(amount)} ${isOne(amount) ? name : plural(name)}`;
  }],
  [new RegExp(`(${N})\\s?%`, "g"), (_match, amount) => `${number(amount)} percent`],
  [/\b(\d+)\/(\d+)\b/g, (match, part, whole) => FRACTIONS[match] ?? `${number(part)} out of ${number(whole)}`],
  [/\b(\d+)(?:st|nd|rd|th)\b/g, (_match, value) => ordinal(Number(value))],
  // Numbers that are left, apart from the letters around them.
  [/(?<=\d):(?=\d)/g, " to "],
  [/(?<=\p{L})[-:](?=\d)|(?<=\d)-(?=\p{L})/gu, " "],
  [/(?<=\p{L})(?=\d)|(?<=\d)(?=\p{L})/gu, " "],
  [new RegExp(N, "g"), plainNumber],
  // Signs between words.
  [/\s*&\s*/g, " and "], [/\s*≥\s*/g, " at least "], [/\s*≤\s*/g, " at most "], [/\s*±\s*/g, " plus or minus "], [/\s*=+\s*/g, " equals "], [/\s*×\s*/g, " times "],
  [/\+\+/g, " plus plus"], [/(?<=[\p{L}\d]) ?\+ ?(?=\p{L})/gu, " plus "], [/(?<=[\p{L}\d])\+/gu, " plus"], [/%/g, " percent "], [/(^|\s)@(?=\p{L})/gu, "$1"], [/@/g, " at "],
  [/(?<=\p{L})–(?=\p{L})/gu, " to "],
  // Pauses.
  [/\s*(?:[—–|•·]|(?<=\s)-{1,3}(?=\s))\s*/g, ", "],
  [/\s*[([{]\s*/g, ", "], [/\s*[)\]}](?=\s*[.,;:!?])/g, ""], [/\s*[)\]}]\s*/g, ", "],
  [/(?:\.\s?){2,}|…/g, (_dots, at, text) => (/^\s*\p{Ll}/u.test(text.slice(at).replace(/^[.…\s]+/, "")) ? ", " : ". ")],
  [/(?<!\p{L})['‘’]|['‘’](?!\p{L})|["“”«»*`#^~<>$£€¥₹₨\\/_]/gu, (sign, at, text) => (/['’]/.test(sign) && text[at - 1] === "s" ? "'" : /[\\/_]/.test(sign) ? " " : "")],
  [/\s+/g, " "], [/\s+(?=[.,;:!?])/g, ""], [/[,;:]+(?=[.,;:!?])/g, ""], [/([!?])[.!?]+/g, "$1"], [/\.{2,}/g, "."], [/^[\s.,;:!?]+/, ""],
];

/** Written text to plain words and punctuation. */
export function readable(text) {
  let result = text;
  for (const [pattern, replacement] of REWRITES) result = result.replace(pattern, replacement);
  return result.trim();
}

/** The sentences of a text that went through `readable`, each with its closing mark. */
export function sentences(text) {
  return (text.match(/[^.!?]+[.!?]*/g) ?? []).map((sentence) => sentence.replace(/^[\s,;:]+/, "").trim()).filter((sentence) => /\p{L}/u.test(sentence));
}

const NOT_AN_END = /(?:^|[\s("'])(?:mr|mrs|ms|dr|prof|st|vs|no|etc|e\.?g|i\.?e|approx|inc|ltd|corp|dept|\p{L}|\d+)\.$/iu;

/**
 * Splits text that is still arriving into what can be spoken now and what has
 * to wait for the rest of its sentence.
 */
export function finished(text) {
  let end = 0;
  for (const match of text.matchAll(/[.!?…]+["'”’)\]]*(?=\s|$)|\n/g)) {
    const at = match.index + match[0].length;
    if (!NOT_AN_END.test(text.slice(0, at))) end = at;
  }
  return [text.slice(0, end), text.slice(end)];
}
