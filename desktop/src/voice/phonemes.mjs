// Turns plain words into the British phonemes Kokoro was trained on. The rules
// for endings, little words and stress follow misaki, Kokoro's own front end
// (Apache-2.0); data/pronunciation-by-role.json is extracted from its lexicon.
import { readFileSync } from "node:fs";

const BY_ROLE = new Map(Object.entries(JSON.parse(readFileSync(new URL("data/pronunciation-by-role.json", import.meta.url), "utf8"))));
const set = (text) => new Set(text.split(" "));

/** Names and terms the lexicon lacks or says differently. */
const OWN_WORDS = new Map(Object.entries({
  jarvis: "ʤˈɑːvɪs", ultron: "ˈʌltɹɒn", wispos: "wˈɪsp ˌQˈɛs",
  openai: "ˈQpᵊn ˌAˈI", chatgpt: "ʧˈat ʤˌiːpˌiːtˈiː", github: "ɡˈɪthʌb", deepseek: "dˈiːpsiːk",
  kubernetes: "kˌuːbənˈɛtiːz", postgres: "pˈQstɡɹɛs", postgresql: "pˈQstɡɹɛs kjˌuːˈɛl", mysql: "mˌI ˌɛskjˌuːˈɛl", sqlite: "sˈiːkwᵊl lˌIt",
  redis: "ɹˈɛdɪs", nginx: "ˈɛnʤɪn ˈɛks", oauth: "ˈQɔːθ", vite: "vˈiːt", vitest: "vˈiːtɛst", macos: "mˈak ˌQˈɛs", ios: "ˌIˌQˈɛs",
  json: "ʤˈAsᵊn", yaml: "jˈamᵊl", toml: "tˈɒmᵊl", async: "ˈAsɪŋk", stdout: "stˈandəd ˈWt", stderr: "stˈandəd ˈɛɹə", regex: "ɹˈɛʤɛks",
  todo: "tˌuːdˈuː", todos: "tˌuːdˈuːz", wifi: "wˈIfˌI", repos: "ɹˈiːpQz", cuda: "kˈuːdə", owasp: "ˈQwɒsp", vscode: "vˌiːˈɛs kˈQd",
  versus: "vˈɜːsəs", queries: "kwˈɪəɹiz", nguyen: "wˈɪn",
}));

const LETTERS = {
  A: "ˈA", B: "bˈiː", C: "sˈiː", D: "dˈiː", E: "ˈiː", F: "ˈɛf", G: "ʤˈiː", H: "ˈAʧ", I: "ˈI", J: "ʤˈA", K: "kˈA", L: "ˈɛl", M: "ˈɛm",
  N: "ˈɛn", O: "ˈQ", P: "pˈiː", Q: "kjˈuː", R: "ˈɑː", S: "ˈɛs", T: "tˈiː", U: "jˈuː", V: "vˈiː", W: "dˈʌbᵊljuː", X: "ˈɛks", Y: "wˈI", Z: "zˈɛd",
};
/** Written in capitals and still said as words. Longer ones are when the lexicon knows them. */
const SHORT_WORDS_IN_CAPITALS = set("RAM ROM GIF PIN SIM VAT CAD DOS GUI LAN WAN OK AI SQL"
  + " ALL AND ANY ARE AS AT BE BUT BY CAN DID DO END FOR GET GO HAS HOW IF MAY MY NEW NO NOT NOW OF OFF ON ONE OR OUT RUN SET SO THE TO TOO TWO UP USE WAS WE WHY YES YOU");
/** Second halves of the compounds that people keep inventing. */
const COMPOUND_ENDINGS = set("back base board book bot box down file fix flow front hook host in line link list load lock log map name off out over page"
  + " pad path point proof room server set side space stack stamp time tip up view ware wide word work yard zone");

const BEFORE_VERB = set("to will would can could shall should may might must do does did don't doesn't didn't can't cannot won't wouldn't shouldn't couldn't"
  + " let's please i you we they who i'll you'll we'll they'll it'll i'd we'd not never always also then");
const AFTER_VERB = set("the a an this that these those my your his her its our their it them him me us you all any each every some both");
const BEFORE_NOUN = set("a an the this that these those my your his her its our their no any some each every all both another first last next new old latest"
  + " current previous of in on at with for by from per into about without between under via recent more most many few several two three four five six seven eight nine ten");
const AFTER_NOUN = set("is are was were has have had of in for failed succeeded needs need");
const FORMS_OF_BE = set("is are was were be been being am get gets got i'm it's that's they're we're you're");
const FORMS_OF_HAVE = set("have has had having i've you've we've they've already just");
const PRONOUNS = set("i you he she we they it who");

const VOWELS = set("A I O Q W Y a i u ɑ ɒ ɔ ə ɛ ɜ ɪ ʊ ʌ ᵊ");
const DIPHTHONGS = set("A I O Q W Y ʤ ʧ");
const PRIMARY = "ˈ";
const SECONDARY = "ˌ";
const PAUSE = /^[.,;:!?…—]/;

const isStressed = (phonemes) => phonemes.includes(PRIMARY) || phonemes.includes(SECONDARY);
const quieter = (phonemes) => phonemes.replaceAll(SECONDARY, "").replaceAll(PRIMARY, SECONDARY);

/** Puts a stress mark in front of the first vowel of a word that has none. */
function stress(phonemes, mark) {
  if (isStressed(phonemes)) return phonemes;
  const at = Array.from(phonemes).findIndex((sound) => VOWELS.has(sound));
  return at < 0 ? phonemes : phonemes.slice(0, at) + mark + phonemes.slice(at);
}

/** "API": every letter by name, the last one strongest. */
export function spellOut(letters) {
  const names = quieter(Array.from(letters.toUpperCase(), (letter) => LETTERS[letter] ?? "").join(""));
  const last = names.lastIndexOf(SECONDARY);
  return last < 0 ? names : names.slice(0, last) + PRIMARY + names.slice(last + 1);
}

function withS(stem) {
  if (/[ptkfθ]$/.test(stem)) return `${stem}s`;
  return `${stem}${/[szʃʒʧʤ]$/.test(stem) ? "ɪz" : "z"}`;
}

function withEd(stem) {
  if (/[pkfθʃsʧ]$/.test(stem)) return `${stem}t`;
  return `${stem}${/[td]$/.test(stem) ? "ɪd" : "d"}`;
}

export class Phonemizer {
  #lexicon = new Map();
  #speller;

  /** `lexicon` is the text of lexicon-gb-en.txt: a word and its phonemes, spaced, on each line. */
  constructor(lexicon, speller) {
    for (let from = 0; from < lexicon.length;) {
      const end = lexicon.indexOf("\n", from);
      const line = lexicon.slice(from, end < 0 ? undefined : end);
      const space = line.indexOf(" ");
      if (space > 0) this.#lexicon.set(line.slice(0, space), line.slice(space + 1));
      from = end < 0 ? lexicon.length : end + 1;
    }
    this.#speller = speller;
  }

  #lookUp(word) {
    return this.#lexicon.get(word)?.replace(/\s+/g, "");
  }

  /** Plain text (see text.mjs) to phonemes; punctuation is kept because it shapes the melody. */
  convert(text) {
    const tokens = text.replaceAll("’", "'").match(/[\p{L}\p{M}]+(?:['-][\p{L}\p{M}]+)*'?|[.,;:!?…—]+/gu) ?? [];
    let next = null; // The first sound that follows, or null before a pause.
    let output = "";
    // From the end, because "the", "to" and others depend on what follows.
    for (let index = tokens.length - 1; index >= 0; index -= 1) {
      const token = tokens[index];
      if (PAUSE.test(token)) {
        output = token + (output && ` ${output}`);
        next = null;
        continue;
      }
      const phonemes = this.#word(token, { before: tokens.slice(Math.max(0, index - 3), index), after: tokens[index + 1], next });
      if (!phonemes) continue;
      output = phonemes + (output && !PAUSE.test(output) ? " " : "") + output;
      next = phonemes.replace(/^[ˈˌ]+/, "")[0];
    }
    return output;
  }

  #word(token, context) {
    const word = token.toLowerCase();
    return this.#littleWord(token, word, context)
      ?? this.#capitals(token, context)
      ?? this.#known(token, word, context)
      ?? this.#inflected(word, context)
      ?? this.#compound(token, context)
      ?? this.#unknown(token);
  }

  #littleWord(token, word, { before, after, next }) {
    const previous = before.at(-1)?.toLowerCase();
    switch (word) {
      case "a": {
        const opens = !previous || PAUSE.test(previous);
        return token === "a" || (opens && next && after === after.toLowerCase()) ? "ɐ" : LETTERS.A;
      }
      case "an": return "ɐn";
      case "i": return `${SECONDARY}I`;
      case "the": return next && VOWELS.has(next) ? "ði" : "ðə";
      case "to":
        if (!next) return "tuː";
        return VOWELS.has(next) ? "tʊ" : "tə";
      case "in": return next ? "ɪn" : "ˈɪn";
      case "am": return token === "AM" ? spellOut(token) : next ? "ɐm" : "am";
      case "used": return after?.toLowerCase() === "to" && !FORMS_OF_BE.has(previous) ? "jˈuːst" : "jˈuːzd";
      case "read": return this.#isPast(before) ? "ɹˈɛd" : "ɹˈiːd";
      case "live": return /^(?:in|on|at|with|here|there)$/.test(after ?? "") && !FORMS_OF_BE.has(previous) && !/^goe?s?$|^went$/.test(previous ?? "") ? "lˈɪv" : "lˈIv";
      case "content": case "contents": return `kˈɒntɛnt${word === "contents" ? "s" : ""}`;
      default: return null;
    }
  }

  /** "I read it", "has been read", but "can you read it" and "read the file". */
  #isPast(before) {
    const words = before.map((word) => word.toLowerCase());
    if (words.some((word) => BEFORE_VERB.has(word) && !PRONOUNS.has(word))) return false;
    const previous = words.at(-1);
    return PRONOUNS.has(previous) || FORMS_OF_BE.has(previous) || FORMS_OF_HAVE.has(previous);
  }

  #capitals(token, { before, after }) {
    const plural = /^(\p{Lu}{2,})('?s)$/u.exec(token);
    const letters = plural?.[1] ?? token;
    if (!/^\p{Lu}+$/u.test(letters)) return null;
    if (letters.length === 1) return LETTERS[letters] ?? null;
    const word = letters.toLowerCase();
    const loud = [before.at(-1), after].some((neighbour) => /^\p{Lu}{4,}$/u.test(neighbour ?? "") && this.#lexicon.has(neighbour.toLowerCase()));
    let phonemes = OWN_WORDS.get(word);
    if (!phonemes && (letters.length > 3 || loud || SHORT_WORDS_IN_CAPITALS.has(letters))) phonemes = this.#lookUp(word);
    if (!phonemes && letters.length > 4 && /[AEIOU]/.test(letters)) phonemes = this.#inflected(word, {}) ?? this.#unknown(word);
    phonemes = phonemes ? stress(phonemes, PRIMARY) : spellOut(letters);
    return plural ? withS(phonemes) : phonemes;
  }

  #known(token, word, context) {
    const own = OWN_WORDS.get(word);
    if (own) return own;
    let phonemes = this.#lookUp(word);
    if (!phonemes) return null;
    const role = BY_ROLE.get(word);
    if (role) phonemes = role[context.next ? this.#role(context) : "end"] ?? (context.next ? null : role[this.#role(context)]) ?? phonemes;
    return token === word ? phonemes : stress(phonemes, SECONDARY);
  }

  /** A light guess at whether the word is something that is done or a thing. */
  #role({ before, after }) {
    const previous = before?.at(-1)?.toLowerCase();
    const following = after?.toLowerCase();
    if (BEFORE_NOUN.has(previous)) return "noun";
    if (BEFORE_VERB.has(previous) || AFTER_VERB.has(following)) return "verb";
    return AFTER_NOUN.has(following) ? "noun" : "none";
  }

  /** Regular endings of words the lexicon has. */
  #inflected(word, context) {
    const find = (stem) => (stem.length > 1 ? OWN_WORDS.get(stem) ?? this.#known(stem, stem, { ...context, next: "." }) : null);
    const first = (stems, ending) => {
      for (const stem of stems) {
        const phonemes = find(stem);
        if (phonemes) return ending(phonemes);
      }
      return null;
    };
    if (word.endsWith("'s")) return this.#ending(word.slice(0, -2), withS, context);
    if (word.endsWith("s'")) return this.#word(word.slice(0, -1), { before: [], ...context });
    if (/[^s]s$/.test(word)) {
      return first([word.slice(0, -1), ...(word.endsWith("es") ? [word.slice(0, -2)] : []), ...(word.endsWith("ies") ? [`${word.slice(0, -3)}y`] : [])], withS);
    }
    if (word.endsWith("ed")) {
      return first([word.slice(0, -1), word.slice(0, -2), ...(/(.)\1ed$/.test(word) ? [word.slice(0, -3)] : []), ...(word.endsWith("ied") ? [`${word.slice(0, -3)}y`] : [])], withEd);
    }
    if (word.length > 4 && word.endsWith("ing")) {
      return first([word.slice(0, -3), `${word.slice(0, -3)}e`, ...(/(.)\1ing$/.test(word) ? [word.slice(0, -4)] : [])], (stem) =>
        // A silent r comes back before a vowel: "refactor", "refactoring".
        `${stem}${/[əː]$/.test(stem) && /r(?:e?|r)ing$/.test(word) ? "ɹ" : ""}ɪŋ`);
    }
    return null;
  }

  #ending(stem, ending, context) {
    const phonemes = this.#word(stem, { before: [], ...context });
    return phonemes && ending(phonemes);
  }

  /** "follow-up", "WebSocket", "changelog": the parts are said as one word. */
  #compound(token, context) {
    let parts = token.split("-").flatMap((part) => part.match(/\p{Lu}+(?!\p{Ll})|\p{Lu}?[\p{Ll}\p{M}']+|./gu) ?? []);
    if (parts.length < 2) {
      const at = [5, 4, 3, 2].map((size) => token.length - size)
        .find((split) => split > 2 && COMPOUND_ENDINGS.has(token.slice(split)) && this.#lexicon.has(token.slice(0, split).toLowerCase()));
      if (!at) return null;
      parts = [token.slice(0, at), token.slice(at)];
    }
    const sounds = parts.map((part, index) => this.#word(part, { before: [], after: parts[index + 1], next: index + 1 < parts.length ? "." : context.next }));
    if (parts.some((part) => /^\p{Lu}+$/u.test(part)) || sounds.some((sound) => sound?.includes(" "))) return sounds.filter(Boolean).join(" ");
    // Only the heavier half keeps its main stress.
    const weight = (sound) => Array.from(sound).reduce((sum, char) => sum + (DIPHTHONGS.has(char) ? 2 : 1), 0);
    const stressed = sounds.map((sound, index) => ({ index, sound })).filter(({ sound }) => sound?.includes(PRIMARY))
      .sort((one, two) => weight(one.sound) - weight(two.sound));
    if (stressed.length > 1) for (const { index, sound } of stressed.slice(0, Math.floor(stressed.length / 2))) sounds[index] = quieter(sound);
    return sounds.filter(Boolean).join("");
  }

  #unknown(token) {
    const plain = token.normalize("NFD").replace(/[^A-Za-z'-]/g, "");
    if (!plain) return null;
    // "js", "md", "npm": nothing that could be said as a word.
    if (plain.length < 6 && !/[aeiouy]/i.test(plain)) return spellOut(plain);
    return this.#speller?.spell(plain) || spellOut(plain);
  }
}
