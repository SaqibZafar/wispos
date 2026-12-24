import { markdownToPlainText } from "@/lib/markdown-plain-text";
import { plainText } from "./words";

/** Long replies are read this far; the screen shows the rest. */
export const SPOKEN_SENTENCES = 4;

interface Block {
  text: string;
  /** Nothing that arrives later can change or lengthen it. */
  closed: boolean;
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const LIST_ITEM = /^\s*(?:[-*+•]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/;
const HEADING = /^\s{0,3}#{1,6}\s+/;
const RULE = /^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,}|=+\s*)$/;
const TABLE = /^\s*\|/;

/**
 * The paragraphs, headings and list items of a Markdown text, one block each.
 * Code, tables and rules are left out. While the text is still arriving, the
 * last block stays open.
 */
function readBlocks(markdown: string, complete: boolean): Block[] {
  const blocks: Block[] = [];
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let open: Block | null = null;
  let fence = "";
  const close = () => {
    if (open) open.closed = true;
    open = null;
  };
  const start = (text: string) => {
    close();
    open = { text, closed: false };
    blocks.push(open);
  };

  lines.forEach((raw, index) => {
    const growing = !complete && index === lines.length - 1;
    const marker = FENCE.exec(raw)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = "";
      return;
    }
    if (marker) {
      close();
      fence = marker;
      return;
    }
    const line = raw.replace(/^(?:\s{0,3}>\s?)+/, "");
    if (!line.trim()) {
      if (!growing) close();
      return;
    }
    if (TABLE.test(line) || RULE.test(line)) return close();
    if (HEADING.test(line)) {
      start(line.replace(HEADING, ""));
      if (!growing) close();
      return;
    }
    if (LIST_ITEM.test(line)) return start(line.replace(LIST_ITEM, ""));
    // Chat messages often break lines without a blank one; a capital after an
    // unfinished line starts a new thought, anything else is wrapped text.
    const text = line.trim();
    const current = open as Block | null;
    if (!current || (/[^.!?…:;,]$/.test(current.text) && /^[\p{Lu}\p{Extended_Pictographic}]/u.test(text))) start(text);
    else current.text += ` ${text}`;
  });
  if (complete) close();
  return blocks;
}

const ABBREVIATION = /(?:^|[\s("'[])(?:mr|mrs|ms|dr|prof|st|vs|etc|e\.?g|i\.?e|approx|inc|ltd|corp|dept|est|fig|a\.m|p\.m|u\.s|u\.k|\p{L}|\d{1,3})\.$/iu;

/** Splits where a sentence ends, never inside inline code or a link. */
function splitBlock({ text, closed }: Block): string[] {
  const sentences: string[] = [];
  let from = 0;
  let code = false;
  let link = false;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!;
    if (char === "`") code = !code;
    else if (code) continue;
    else if (char === "[") link = true;
    else if (link) {
      if ((char === "]" && text[at + 1] !== "(") || char === ")") link = false;
    } else if (/[.!?…]/.test(char)) {
      let end = at + 1;
      while (end < text.length && /[.!?…"'”’)\]*_~]/.test(text[end]!)) end += 1;
      if (end >= text.length || !/\s/.test(text[end]!)) continue;
      if (char === "." && end === at + 1 && ABBREVIATION.test(text.slice(from, end))) continue;
      sentences.push(text.slice(from, end));
      from = end;
      at = end - 1;
    }
  }
  if (closed) sentences.push(text.slice(from));
  return sentences.map((sentence) => sentence.trim()).filter(Boolean);
}

/** A short name is readable aloud; a command line is not. */
function speakCode(code: string): string {
  const text = code.trim();
  if (/^https?:\/\//i.test(text)) return text;
  if (/^[^\s]*[\\/][^\s]*$/.test(text)) return text.split(/[\\/]/).filter(Boolean).pop() ?? "";
  return text.length > 32 || /[|&;{}()<>$=\\]/.test(text) ? "the code on screen" : text;
}

/** One sentence without its markup, or "" when nothing is left to say. */
function speakable(sentence: string): string {
  const words = markdownToPlainText(sentence
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    // Targets may hold one pair of brackets of their own.
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)/g, "$1")
    .replace(/(`+)([\s\S]*?)\1/g, (_match, _ticks, code: string) => speakCode(code)));
  return /[\p{L}\p{N}]/u.test(words) ? words : "";
}

/**
 * The sentences of a Markdown reply, ready to be spoken: no code, links by
 * their label, list items and headings as sentences. How numbers, symbols and
 * addresses are said is up to the engine.
 *
 * With `complete: false` the text is still arriving and only sentences that
 * are certain are returned. Later calls only ever add to that list.
 */
export function speechSentences(markdown: string, complete = true): string[] {
  return readBlocks(markdown, complete).flatMap(splitBlock).map(speakable).filter(Boolean);
}

/** Remembers what was said for one request, so a stream and the final message never repeat each other. */
export class SpokenLedger {
  private readonly said = new Set<string>();

  has(sentence: string): boolean {
    return this.said.has(plainText(sentence));
  }

  add(sentence: string): void {
    this.said.add(plainText(sentence));
  }
}

export interface ReplyPlan {
  speak: string[];
  /** Sentences were left out: say that the rest is on screen. */
  more: boolean;
}

/** What to say of a message, given which of its sentences were already spoken. */
export function planReply(sentences: readonly string[], ledger: SpokenLedger, complete: boolean): ReplyPlan {
  const fresh = sentences.filter((sentence) => !ledger.has(sentence));
  const room = Math.max(0, SPOKEN_SENTENCES - (sentences.length - fresh.length));
  // One more sentence is quicker to say than to point at.
  if (complete && fresh.length <= room + 1) return { speak: fresh, more: false };
  return { speak: fresh.slice(0, room), more: complete };
}

/** What can be said already of an answer that is still being written: each sentence once it is complete. */
export const sayWhileWriting = (markdown: string, ledger: SpokenLedger): string[] =>
  planReply(speechSentences(markdown, false), ledger, false).speak;
