import { describe, expect, it } from "vitest";
import { buildMenu, type MenuFacts } from "./menu-entries";

const COMPANY = { id: "company-1", name: "Acme", issuePrefix: "ACM" };
const facts = (company: MenuFacts["company"], commander: MenuFacts["commander"] = { name: "Wisp", unsaved: false }): MenuFacts => ({
  commander, company, companies: company ? [company] : [], flags: {}, hidden: new Set(), hiddenLoaded: true, hosted: false, signedIn: false,
  counts: { unreadChats: 0, decisions: 0, inbox: 0, failedRuns: 0, approvals: 0, joinRequests: 0, liveRuns: 0 },
  agents: [], projects: [], recentTasks: [], pins: [], pinnedTasks: [], canPin: false,
  pluginSettingsPages: [], systemPlugins: [], profilePath: null,
});

describe("the commander in the menu", () => {
  it("comes first, before everything of an organization, under the name it goes by now", () => {
    const [first] = buildMenu(facts(COMPANY, { name: "Ultron", unsaved: false }));
    expect(first).toMatchObject({ id: "commander", entries: [{ key: "page:commander", label: "Ultron", to: "/commander" }] });
    expect(first!.entries[0]!.names).toContain("commander");
    expect(first!.entries[0]!.state).toBeUndefined();
  });

  it("says when one of its files has text that is not saved yet", () => {
    const [first] = buildMenu(facts(COMPANY, { name: "Wisp", unsaved: true }));
    expect(first!.entries[0]!.state).toEqual({ label: "Unsaved changes", tone: "waiting" });
  });

  it("is offered without an organization, because it belongs to none", () => {
    const sections = buildMenu(facts(null));
    expect(sections.map((section) => section.id)).toContain("commander");
    expect(sections.flatMap((section) => section.entries).some((entry) => entry.key.startsWith("page:") && entry.key !== "page:commander")).toBe(false);
  });

  it("is not offered where there is no commander", () => {
    for (const company of [COMPANY, null]) {
      expect(buildMenu(facts(company, null)).flatMap((section) => section.entries).some((entry) => entry.key === "page:commander")).toBe(false);
    }
  });

  it("has no entries that change the persona: that is chosen in Interface & voice only", () => {
    const entries = buildMenu(facts(COMPANY)).flatMap((section) => section.entries);
    expect(entries.filter((entry) => entry.key.startsWith("persona:") || entry.action?.startsWith("persona:"))).toEqual([]);
    expect(entries.find((entry) => entry.key === "page:interface")?.names).toEqual(expect.arrayContaining(["wisp", "ultron", "persona", "voice"]));
  });
});
