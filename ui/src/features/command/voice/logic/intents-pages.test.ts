import { describe, expect, it } from "vitest";
import { DESTINATIONS } from "../../menu/destinations";
import { matchIntent, matchNamed, NOT_PAGE_NAMES, PAGES, SETTLED_NAMES } from "./intents";
import { plainText } from "./words";

/** Every name the assistant answered to before it read the menu's list. */
const NAMES_BEFORE = [
  "home", "home page", "homepage", "home screen", "main screen", "main page", "start page", "dashboard", "command center", "command centre",
  "tasks", "task list", "issues", "to dos", "todos", "to do list", "todo list", "agents", "agent list", "agent roster", "team", "agency",
  "chats", "chat", "conversations", "messages", "approvals", "pending approvals", "approval queue", "decisions", "pending decisions",
  "decision queue", "inbox", "notifications", "projects", "project list", "goals", "objectives", "routines", "schedules", "scheduled tasks",
  "automations", "skills", "skill library", "apps", "connections", "integrations", "connectors", "activity", "activity log", "activity feed",
  "audit log", "costs", "cost", "spend", "spending", "budget", "budgets", "expenses", "settings", "company settings", "organization settings",
  "organisation settings", "interface", "interface settings", "voice settings", "speech settings", "microphone settings", "audio settings",
  "sound settings", "members", "people", "users", "team members", "artifacts", "artefacts", "files", "documents", "deliverables",
  "org chart", "organization chart", "organisation chart", "organization", "organisation", "org", "timeline", "search", "companies",
  "organizations", "organisations", "company list",
];

describe("pages by name", () => {
  it("opens every page of the menu, by its label and by its other names", () => {
    for (const destination of DESTINATIONS) {
      expect(PAGES[destination.id]?.path, destination.id).toBe(destination.to);
      let reachable = false;
      for (const name of [destination.label, ...destination.names]) {
        const plain = plainText(name);
        const intent = matchIntent(`open ${name}`);
        if (plain in NOT_PAGE_NAMES) continue;
        const expected = SETTLED_NAMES[plain] ?? destination.id;
        expect(intent, `${destination.id}: ${name}`).toEqual({ kind: "open", page: expected });
        // Home follows the interface, and in the command view it is the command screen.
        reachable ||= expected === destination.id || (destination.id === "command" && expected === "home");
      }
      expect(reachable, `${destination.id} answers to none of its names`).toBe(true);
    }
  });

  it("still answers to every name it knew before", () => {
    for (const name of NAMES_BEFORE) expect(matchIntent(`open the ${name}`)?.kind, name).toBe("open");
  });

  it("settles the names that two pages share", () => {
    const opens = (text: string) => matchIntent(text);
    expect(opens("Open the inbox")).toEqual({ kind: "open", page: "decisions" });
    expect(opens("Show me the task updates")).toEqual({ kind: "open", page: "inbox" });
    expect(opens("Open connections")).toEqual({ kind: "open", page: "connections" });
    expect(opens("Open the apps")).toEqual({ kind: "open", page: "apps" });
    expect(opens("Go to the dashboard")).toEqual({ kind: "open", page: "home" });
    expect(opens("Open the classic dashboard")).toEqual({ kind: "open", page: "dashboard" });
    expect(opens("Show me my tasks")).toEqual({ kind: "open", page: "tasks" });
    expect(opens("Open the budgets")).toEqual({ kind: "open", page: "budgets" });
    expect(opens("Open the secrets")).toEqual({ kind: "open", page: "secrets" });
    expect(opens("Take me to the adapters page")).toEqual({ kind: "open", page: "adapters" });
  });
});

describe("the rest of the app by voice", () => {
  it("opens the menu, the settings, the palette and the dialogs", () => {
    expect(matchIntent("Open the menu")).toEqual({ kind: "menu", part: "all" });
    expect(matchIntent("Menu")).toEqual({ kind: "menu", part: "all" });
    expect(matchIntent("Show all settings")).toEqual({ kind: "menu", part: "settings" });
    expect(matchIntent("Show me all the settings, please")).toEqual({ kind: "menu", part: "settings" });
    expect(matchIntent("Open the command palette")).toEqual({ kind: "palette" });
    expect(matchIntent("New task")).toEqual({ kind: "create", what: "task" });
    expect(matchIntent("Create a new task")).toEqual({ kind: "create", what: "task" });
    expect(matchIntent("New agent")).toEqual({ kind: "create", what: "agent" });
    expect(matchIntent("Create a project")).toEqual({ kind: "create", what: "project" });
    expect(matchIntent("Invite someone")).toEqual({ kind: "invite" });
    expect(matchIntent("Invite people to the organisation")).toEqual({ kind: "invite" });
  });

  it("knows the menu's other entries by their labels", () => {
    expect(matchIntent("Ultron view")).toEqual({ kind: "persona", persona: "ultron" });
    expect(matchIntent("Switch to the Jarvis view")).toEqual({ kind: "persona", persona: "jarvis" });
    expect(matchIntent("Native view")).toEqual({ kind: "interface", mode: "classic" });
    expect(matchIntent("Setup")).toEqual({ kind: "setup" });
    expect(matchIntent("New organisation")).toEqual({ kind: "create", what: "organization" });
    expect(matchIntent("Open your profile")).toEqual({ kind: "open", page: "profile" });
    expect(matchIntent("Open the documentation")).toEqual({ kind: "link", link: "docs" });
    expect(matchIntent("Share feedback")).toEqual({ kind: "link", link: "feedback" });
    expect(matchIntent("Connect apps")).toEqual({ kind: "open", page: "apps" });
  });

  it("searches, and opens a task by its identifier however it was heard", () => {
    expect(matchIntent("Search for the launch plan")).toEqual({ kind: "search", words: "the launch plan" });
    expect(matchIntent("Open task ACM-12")).toEqual({ kind: "task", identifier: "ACM-12" });
    expect(matchIntent("Open task A C M 12.")).toEqual({ kind: "task", identifier: "ACM-12" });
    expect(matchIntent("Show me issue acm 7")).toEqual({ kind: "task", identifier: "ACM-7" });
    expect(matchIntent("Open ACM-12")).toEqual({ kind: "task", identifier: "ACM-12" });
  });

  it("leaves names to the app's lists and requests to the agent", () => {
    expect(matchIntent("Open Friday")).toBeNull();
    expect(matchNamed("Open Friday")).toEqual({ kind: "named", name: "friday", type: "any", explicit: false });
    expect(matchNamed("Open the CEO")).toEqual({ kind: "named", name: "ceo", type: "any", explicit: false });
    expect(matchNamed("Open project Apollo")).toEqual({ kind: "named", name: "apollo", type: "project", explicit: true });
    expect(matchNamed("Show me agent Friday")).toEqual({ kind: "named", name: "friday", type: "agent", explicit: true });
    expect(matchNamed("Switch to Globex")).toEqual({ kind: "named", name: "globex", type: "organization", explicit: false });
    expect(matchNamed("Switch to the organisation Globex")).toEqual({ kind: "named", name: "globex", type: "organization", explicit: true });
    for (const request of ["Open tasks for the launch", "Open a task for fixing the login bug", "Show me the agents that failed last night", "Switch the agent to a cheaper model"]) {
      expect(matchIntent(request), request).toBeNull();
      expect(matchNamed(request), request).toBeNull();
    }
  });
});
