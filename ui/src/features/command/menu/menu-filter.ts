import type { MenuEntry, MenuSection } from "./menu-entries";

/** Lower case, no accents, single spaces: "Café  Plan" and "cafe plan" are the same words. */
export function normalize(text: string): string {
  return text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9#@]+/g, " ").trim();
}

const words = (text: string) => text.split(" ").filter(Boolean);

/** Letters of `query` appear in `text` in order: "expr" finds "experimental". */
function inOrder(text: string, query: string): boolean {
  let at = 0;
  for (const letter of query) {
    at = text.indexOf(letter, at);
    if (at === -1) return false;
    at += 1;
  }
  return true;
}

function scoreText(text: string, query: string, weight: number): number {
  if (!text) return 0;
  if (text === query) return 100 * weight;
  if (text.startsWith(query)) return 80 * weight;
  if (words(text).some((word) => word.startsWith(query))) return 60 * weight;
  if (text.includes(query)) return 30 * weight;
  return 0;
}

/**
 * How well an entry answers what was typed; 0 when it does not. Its own name
 * counts most, then the other names it goes by, then the heading above it.
 */
export function scoreEntry(entry: Pick<MenuEntry, "label" | "names">, query: string, heading = ""): number {
  const typed = normalize(query);
  if (!typed) return 1;
  const label = normalize(entry.label);
  const names = entry.names.map(normalize);
  const title = normalize(heading);

  const whole = Math.max(scoreText(label, typed, 10), ...names.map((name) => scoreText(name, typed, 7)), scoreText(title, typed, 2));
  if (whole > 0) return whole + Math.max(0, 40 - label.length) / 10;

  // Several words: each must be found somewhere, in any order ("settings plugin").
  const parts = words(typed);
  if (parts.length > 1) {
    const haystack = [label, ...names, title].join(" ");
    const found = parts.every((part) => words(haystack).some((word) => word.startsWith(part)) || haystack.includes(part));
    if (found) return 150 + parts.filter((part) => label.includes(part)).length * 20;
  }
  if (typed.length >= 3 && inOrder(label, typed)) return 20 + Math.max(0, 40 - label.length) / 10;
  return 0;
}

export interface FilteredMenu {
  sections: MenuSection[];
  best: MenuEntry | null;
  total: number;
}

/**
 * The sections with only what matches, best first within each. With nothing
 * typed every section is returned whole, as it was built.
 */
export function filterMenu(sections: readonly MenuSection[], query: string): FilteredMenu {
  if (!normalize(query)) {
    return { sections: [...sections], best: null, total: sections.reduce((sum, section) => sum + section.entries.length, 0) };
  }
  let best: { entry: MenuEntry; score: number } | null = null;
  let total = 0;
  const result: MenuSection[] = [];
  for (const section of sections) {
    const scored = section.entries
      .map((entry, index) => ({ entry, index, score: scoreEntry(entry, query, section.title) }))
      .filter((row) => row.score > 0)
      .sort((a, b) => b.score - a.score || a.index - b.index);
    for (const row of scored) if (!best || row.score > best.score) best = row;
    total += scored.length;
    if (scored.length) result.push({ ...section, entries: scored.map((row) => row.entry), loadingRows: undefined, more: undefined });
  }
  return { sections: result, best: best?.entry ?? null, total };
}
