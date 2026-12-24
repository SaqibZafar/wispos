import { ToolProblem } from "../../application/ports.js";

/** Speech recognition misspells names, so names match by their letters only, and close is close enough. */
export const fold = (text: string) =>
  text.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Optimal string alignment distance: insertions, deletions, substitutions and swapped neighbours. */
function distance(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) rows[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, rows[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, rows[i - 2]![j - 2]! + 1);
      rows[i]![j] = best;
    }
  }
  return rows[a.length]![b.length]!;
}

const allowance = (length: number) => length <= 3 ? 0 : length <= 6 ? 1 : 2;

/** How well `query` names `name`: 0 the same, 1 its beginning or words, 2 a part of it, 3 nearly; null not at all. */
export function closeness(query: string, name: string): number | null {
  const q = fold(query), n = fold(name);
  if (!q || !n) return null;
  const qs = q.replaceAll(" ", ""), ns = n.replaceAll(" ", "");
  if (qs === ns) return 0;
  const words = n.split(" "), asked = q.split(" ");
  if (ns.startsWith(qs) || asked.every((word) => words.some((candidate) => candidate.startsWith(word)))) return 1;
  if (ns.includes(qs)) return 2;
  if (distance(qs, ns) <= allowance(qs.length)) return 3;
  for (let start = 0; start + asked.length <= words.length; start++) {
    if (distance(qs, words.slice(start, start + asked.length).join("")) <= allowance(qs.length)) return 3;
  }
  return null;
}

export interface Found<T> {
  item: T;
  /** It was not named exactly, so the answer should say what was taken. */
  guessed: boolean;
}

/**
 * The one item that `query` names best. Nothing, or several equally good:
 * a `ToolProblem` with the candidates, so that the model can ask or try again.
 */
export function pickOne<T>(items: readonly T[], names: (item: T) => Array<string | null | undefined>, query: string, what: string, describe: (item: T) => string): Found<T> {
  const ranked = items.map((item) => ({ item, score: Math.min(...names(item).map((name) => name ? closeness(query, name) ?? 9 : 9)) }))
    .filter((entry) => entry.score < 9);
  const best = Math.min(...ranked.map((entry) => entry.score));
  const top = ranked.filter((entry) => entry.score === best);
  if (top.length === 1) return { item: top[0]!.item, guessed: best > 0 };
  if (top.length > 1) {
    throw new ToolProblem(`More than one ${what} fits "${query}": ${top.slice(0, 8).map((entry) => describe(entry.item)).join("; ")}${top.length > 8 ? ` and ${top.length - 8} more` : ""}. Ask which one, or use a fuller name.`);
  }
  const known = items.slice(0, 12).map(describe).join("; ");
  throw new ToolProblem(`No ${what} is called "${query}".${known ? ` There are: ${known}${items.length > 12 ? ` and ${items.length - 12} more` : ""}.` : ` There is no ${what} at all.`}`);
}
