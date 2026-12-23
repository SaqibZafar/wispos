import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_COMMAND_PREFERENCES, getCommandPreferences, updateCommandPreferences } from "../../preferences";
import { PERSONA_COPY } from "../copy";
import type { LocalIntent } from "../logic/intents";
import { answerLocally, type AssistantApp, type VoiceControl } from "./local-commands";

const jarvis = PERSONA_COPY.jarvis;
const voice: VoiceControl = { availability: "ready", setHandsFree: async () => true };

describe("answerLocally", () => {
  let app: AssistantApp;
  const answer = async (intent: LocalIntent) => (await answerLocally(intent, app, voice))?.text;

  beforeEach(() => {
    updateCommandPreferences(DEFAULT_COMMAND_PREFERENCES);
    app = {
      accountId: null, company: { id: "c", name: "Acme" }, agent: null, hasAgents: false, loading: false, problem: null,
      liveEvents: true, microphoneInUse: false, readStatus: vi.fn(), readWaiting: vi.fn(async () => ({ titles: [], total: 0 })),
      open: vi.fn(), back: vi.fn(), openSetup: vi.fn(), messageSent: vi.fn(),
    };
  });

  it("opens pages, and without a company only the ones that exist then", async () => {
    expect(await answer({ kind: "open", page: "tasks" })).toBe("Opening your tasks, sir.");
    expect(app.open).toHaveBeenLastCalledWith("/issues");
    await answer({ kind: "open", page: "interface" });
    expect(app.open).toHaveBeenLastCalledWith("/company/settings/interface");

    app.company = null;
    await answer({ kind: "open", page: "interface" });
    expect(app.open).toHaveBeenLastCalledWith("/instance/settings/interface");
    expect(await answer({ kind: "open", page: "tasks" })).toBe(jarvis.noCompany);
    expect(await answer({ kind: "attention" })).toBe(jarvis.noCompany);
    expect(app.open).toHaveBeenCalledTimes(3);
  });

  it("turns the volume in steps and never down to silence", async () => {
    expect(await answer({ kind: "volume", direction: "up" })).toBe(jarvis.adjusted);
    expect(getCommandPreferences().volume).toBe(1);
    expect(await answer({ kind: "volume", direction: "up" })).toBe(jarvis.atLimit);
    updateCommandPreferences({ volume: 0.2 });
    await answer({ kind: "volume", direction: "down" });
    expect(getCommandPreferences().volume).toBe(0.1);
    expect(await answer({ kind: "volume", direction: "down" })).toBe(jarvis.atLimit);

    // The slider in the settings goes lower.
    updateCommandPreferences({ volume: 0.05 });
    expect(await answer({ kind: "volume", direction: "down" })).toBe(jarvis.atLimit);
    expect(getCommandPreferences().volume).toBe(0.05);
    updateCommandPreferences({ volume: 0 });
    await answer({ kind: "volume", direction: "up" });
    expect(getCommandPreferences().volume).toBe(0.15);
  });

  it("switches to the other persona, and knows when it is there already", async () => {
    expect(await answer({ kind: "persona", persona: "jarvis" })).toBe(jarvis.alreadyHere);
    expect(await answer({ kind: "persona", persona: null })).toBe(PERSONA_COPY.ultron.online);
    expect(getCommandPreferences().persona).toBe("ultron");
  });

  it("has nothing to add when the microphone failed", async () => {
    expect(await answerLocally({ kind: "hands-free", on: true }, app, { ...voice, setHandsFree: async () => false })).toBeNull();
  });

  it("names what is waiting, or says that nothing is", async () => {
    expect(await answer({ kind: "attention" })).toBe(jarvis.nothingWaiting);
    app.readWaiting = async () => ({ titles: ["Approve “Hire a support agent”?", "weekly or monthly cohorts", "Get “Exports” moving again."], total: 5 });
    expect(await answer({ kind: "attention" })).toBe(
      "5 things need you, sir. First: Approve “Hire a support agent”? Then: Weekly or monthly cohorts. And: Get “Exports” moving again. The rest are on your decisions page.",
    );
  });
});
