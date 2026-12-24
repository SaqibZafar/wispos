import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_COMMAND_PREFERENCES, updateCommandPreferences } from "../../preferences";
import { PERSONA_COPY } from "../copy";
import { matchIntent, matchNamed, type LocalIntent } from "../logic/intents";
import { answerLocally, type AssistantApp, type VoiceControl } from "./local-commands";

const wisp = PERSONA_COPY.wisp;

describe("opening anything in the app", () => {
  let app: AssistantApp;
  let voice: VoiceControl;
  const say = async (text: string) => {
    const intent: LocalIntent | null = matchIntent(text) ?? matchNamed(text);
    if (!intent) throw new Error(`Not a command: ${text}`);
    return answerLocally(intent, app, voice);
  };

  beforeEach(() => {
    updateCommandPreferences(DEFAULT_COMMAND_PREFERENCES);
    voice = { availability: "ready", setHandsFree: async () => true };
    app = {
      accountId: "user-1", company: { id: "c", name: "Acme" }, loading: false, problem: null, microphoneInUse: false,
      place: () => "/ACM/command", open: vi.fn(), back: vi.fn(), openSetup: vi.fn(),
      openMenu: vi.fn(), openDialog: vi.fn(), openPalette: vi.fn(),
      findNamed: vi.fn(async (type, name) => {
        if (name === "friday" && type !== "project") return { name: "Friday", path: "/agents/friday" };
        if (name === "apollo" && type !== "agent") return { name: "Apollo", path: "/projects/apollo" };
        return null;
      }),
      organizations: [{ id: "c", name: "Acme" }, { id: "g", name: "Globex" }],
      switchOrganization: vi.fn(),
    };
  });

  it("opens every settings page with a short line in British English", async () => {
    expect((await say("Open the secrets"))?.text).toBe("Opening the secrets.");
    expect(app.open).toHaveBeenLastCalledWith("/company/settings/secrets");
    expect((await say("Open connections"))?.text).toBe("Opening the AI connections.");
    expect((await say("Show the organizations"))?.text).toBe("Opening your organisations.");
    updateCommandPreferences({ persona: "ultron" });
    expect((await say("Open the adapters"))?.text).toBe("Opening the adapters.");
  });

  it("does not open a page the menu would not offer", async () => {
    app.canOpen = vi.fn(async (destination) => destination.id !== "secrets");
    expect((await say("Open the secrets"))?.text).toBe(wisp.notOffered("the secrets"));
    expect(app.open).not.toHaveBeenCalled();
    expect((await say("Open the adapters"))?.text).toBe("Opening the adapters.");
    updateCommandPreferences({ persona: "ultron" });
    expect((await say("Open the secrets"))?.text).toBe("The secrets cannot be opened here.");
  });

  it("opens the menu, the palette and the dialogs without asking the server", async () => {
    expect((await say("Open the menu"))?.text).toBe(wisp.opening("the menu"));
    expect(app.openMenu).toHaveBeenLastCalledWith("all");
    await say("Show all settings");
    expect(app.openMenu).toHaveBeenLastCalledWith("settings");
    await say("Open the command palette");
    expect(app.openPalette).toHaveBeenCalledTimes(1);
    expect((await say("New task"))?.text).toBe("Opening a new task.");
    expect(app.openDialog).toHaveBeenLastCalledWith("task");
    await say("New agent");
    expect(app.openDialog).toHaveBeenLastCalledWith("agent");
  });

  it("searches, opens a task, and finds where to invite people", async () => {
    expect((await say("Search for the launch plan"))?.text).toBe("Searching for “the launch plan”.");
    expect(app.open).toHaveBeenLastCalledWith("/search?q=the%20launch%20plan");
    await say("Open task ACM-12");
    expect(app.open).toHaveBeenLastCalledWith("/issues/ACM-12");
    await say("Invite someone");
    expect(app.open).toHaveBeenLastCalledWith("/company/settings/members?tab=invites");
  });

  it("opens agents and projects by name, and passes on what is no name at all", async () => {
    expect((await say("Open Friday"))?.text).toBe("Opening Friday.");
    expect(app.open).toHaveBeenLastCalledWith("/agents/friday");
    expect((await say("Open project Apollo"))?.text).toBe("Opening Apollo.");
    expect(await say("Open the pod bay doors")).toEqual({ text: "", forward: true });
    expect((await say("Open project Zeus"))?.text).toBe(wisp.unknownName("zeus"));
    expect(app.open).toHaveBeenCalledTimes(2);
  });

  it("changes the organization, and passes on a switch to anything else", async () => {
    expect((await say("Switch to Globex"))?.text).toBe("Over to Globex.");
    expect(app.switchOrganization).toHaveBeenCalledWith("g");
    expect(await say("Switch to dark mode")).toEqual({ text: "", forward: true });
  });

  it("needs an organization for what lives in one", async () => {
    app.company = null;
    expect((await say("New task"))?.text).toBe(wisp.noCompany);
    expect(app.openDialog).not.toHaveBeenCalled();
    // The organization itself is what is missing, so that can be created.
    expect((await say("Create an organisation"))?.text).toBe("Opening a new organisation.");
    expect(app.openDialog).toHaveBeenLastCalledWith("organization");
  });
});
