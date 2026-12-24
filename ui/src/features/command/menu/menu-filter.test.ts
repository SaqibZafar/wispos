import { describe, expect, it } from "vitest";
import { filterMenu, normalize, scoreEntry } from "./menu-filter";
import type { MenuEntry, MenuSection } from "./menu-entries";

const entry = (key: string, label: string, names: string[] = []): MenuEntry => ({ key, label, names, icon: null as never, to: `/${key}` });
const section = (id: string, title: string, entries: MenuEntry[]): MenuSection => ({
  id: id as MenuSection["id"], title, column: "pages", entries, loadingRows: 2, more: entry("more", "More"),
});

const SECTIONS = [
  section("main", "Go to", [entry("chats", "Chats", ["messages"]), entry("tasks", "Tasks", ["issues", "tickets"]), entry("decisions", "Inbox", ["decisions"])]),
  section("settings", "Settings", [
    entry("experimental", "Experimental", ["labs"]),
    entry("system-plugins", "Plugins", ["installed plugins"]),
    entry("environments", "Environments", ["sandboxes"]),
  ]),
  section("organization", "Organization", [entry("apps", "Plugins and apps", ["apps"]), entry("agents", "Agents", ["org chart", "team"])]),
];

describe("normalize", () => {
  it("ignores case, accents and punctuation", () => {
    expect(normalize("  Café –  Plan! ")).toBe("cafe plan");
  });
});

describe("scoreEntry", () => {
  it("ranks the label above the other names and those above the heading", () => {
    const label = scoreEntry(entry("a", "Tasks"), "tasks");
    const other = scoreEntry(entry("b", "Work", ["tasks"]), "tasks");
    const heading = scoreEntry(entry("c", "Board"), "tasks", "Tasks");
    expect(label).toBeGreaterThan(other);
    expect(other).toBeGreaterThan(heading);
    expect(heading).toBeGreaterThan(0);
  });

  it("ranks an exact name above a prefix, a word start and a part of a word", () => {
    const exact = scoreEntry(entry("a", "Run"), "run");
    const prefix = scoreEntry(entry("b", "Runs"), "run");
    const word = scoreEntry(entry("c", "Live run"), "run");
    const inside = scoreEntry(entry("d", "Overrun"), "run");
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(word);
    expect(word).toBeGreaterThan(inside);
  });

  it("finds words typed in any order and letters typed in order", () => {
    expect(scoreEntry(entry("a", "Plugin settings"), "settings plugin")).toBeGreaterThan(0);
    expect(scoreEntry(entry("b", "Experimental"), "exprm")).toBeGreaterThan(0);
    expect(scoreEntry(entry("c", "Experimental"), "zz")).toBe(0);
  });
});

describe("filterMenu", () => {
  it("returns every section whole when nothing is typed", () => {
    const result = filterMenu(SECTIONS, "  ");
    expect(result.sections).toHaveLength(3);
    expect(result.total).toBe(8);
    expect(result.best).toBeNull();
    expect(result.sections[0]!.loadingRows).toBe(2);
  });

  it("keeps only matches, best first, and drops empty sections", () => {
    const result = filterMenu(SECTIONS, "plugins");
    expect(result.sections.map((s) => s.id)).toEqual(["settings", "organization"]);
    expect(result.best?.key).toBe("system-plugins");
    expect(result.total).toBe(2);
    // Loading rows and "more" links belong to the unfiltered lists.
    expect(result.sections.every((s) => s.loadingRows === undefined && s.more === undefined)).toBe(true);
  });

  it("finds entries by their other names", () => {
    expect(filterMenu(SECTIONS, "issues").best?.key).toBe("tasks");
    expect(filterMenu(SECTIONS, "org chart").best?.key).toBe("agents");
    expect(filterMenu(SECTIONS, "decisions").best?.key).toBe("decisions");
    expect(filterMenu(SECTIONS, "sandbox").best?.key).toBe("environments");
  });

  it("finds a whole section by its heading", () => {
    const result = filterMenu(SECTIONS, "settings");
    expect(result.sections.map((s) => s.id)).toEqual(["settings"]);
    expect(result.total).toBe(3);
  });

  it("reports nothing found", () => {
    expect(filterMenu(SECTIONS, "zzqx")).toEqual({ sections: [], best: null, total: 0 });
  });
});
