import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_COMMAND_PREFERENCES, getCommandPreferences, updateCommandPreferences } from "../../preferences";
import { PERSONA_COPY } from "../copy";
import type { LocalIntent } from "../logic/intents";
import { answerLocally, type AssistantApp, type VoiceControl } from "./local-commands";

const wisp = PERSONA_COPY.wisp;
const voice: VoiceControl = { availability: "ready", setHandsFree: async () => true };

describe("answerLocally", () => {
  let app: AssistantApp;
  const answer = async (intent: LocalIntent) => (await answerLocally(intent, app, voice))?.text;

  beforeEach(() => {
    updateCommandPreferences(DEFAULT_COMMAND_PREFERENCES);
    app = {
      accountId: null, company: { id: "c", name: "Acme" }, loading: false, problem: null, microphoneInUse: false,
      place: () => "/ACM/command", open: vi.fn(), back: vi.fn(), openSetup: vi.fn(),
    };
  });

  it("opens pages, and without a company only the ones that exist then", async () => {
    expect(await answer({ kind: "open", page: "tasks" })).toBe("Opening your tasks.");
    expect(app.open).toHaveBeenLastCalledWith("/issues");
    await answer({ kind: "open", page: "interface" });
    expect(app.open).toHaveBeenLastCalledWith("/company/settings/interface");

    expect(await answer({ kind: "open", page: "commander" })).toBe("Opening my own page.");
    expect(app.open).toHaveBeenLastCalledWith("/commander");

    app.company = null;
    await answer({ kind: "open", page: "interface" });
    expect(app.open).toHaveBeenLastCalledWith("/instance/settings/interface");
    await answer({ kind: "open", page: "commander" });
    expect(app.open).toHaveBeenLastCalledWith("/instance/commander");
    expect(await answer({ kind: "open", page: "tasks" })).toBe(wisp.noCompany);
    expect(app.open).toHaveBeenCalledTimes(5);
  });

  it("says nothing is missing yet while the organizations load, and why they cannot be read", async () => {
    app.company = null;
    app.loading = true;
    expect(await answer({ kind: "search", words: "launch" })).toBe(wisp.notReady);
    app.loading = false;
    app.problem = "The server is away.";
    expect(await answer({ kind: "search", words: "launch" })).toBe(wisp.unread("The server is away."));
  });

  it("turns the volume in steps and never down to silence", async () => {
    expect(await answer({ kind: "volume", direction: "up" })).toBe(wisp.adjusted);
    expect(getCommandPreferences().volume).toBe(1);
    expect(await answer({ kind: "volume", direction: "up" })).toBe(wisp.atLimit);
    updateCommandPreferences({ volume: 0.2 });
    await answer({ kind: "volume", direction: "down" });
    expect(getCommandPreferences().volume).toBe(0.1);
    expect(await answer({ kind: "volume", direction: "down" })).toBe(wisp.atLimit);

    // The slider in the settings goes lower.
    updateCommandPreferences({ volume: 0.05 });
    expect(await answer({ kind: "volume", direction: "down" })).toBe(wisp.atLimit);
    expect(getCommandPreferences().volume).toBe(0.05);
    updateCommandPreferences({ volume: 0 });
    await answer({ kind: "volume", direction: "up" });
    expect(getCommandPreferences().volume).toBe(0.15);
  });

  it("leaves the persona to the settings, and opens them", async () => {
    expect(await answer({ kind: "persona", persona: "wisp" })).toBe(wisp.alreadyHere);
    expect(await answer({ kind: "persona", persona: null })).toBe(wisp.personaInSettings("Ultron"));
    expect(app.open).toHaveBeenLastCalledWith("/company/settings/interface");
    expect(getCommandPreferences().persona).toBe("wisp");
  });

  it("has nothing to add when the microphone failed", async () => {
    expect(await answerLocally({ kind: "hands-free", on: true }, app, { ...voice, setHandsFree: async () => false })).toBeNull();
  });
});
