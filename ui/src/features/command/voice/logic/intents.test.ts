import { describe, expect, it } from "vitest";
import { matchConsent, matchIntent, PAGES, type LocalIntent, type PageId } from "./intents";

const expectAll = (sentences: readonly string[], intent: LocalIntent | null) => {
  for (const sentence of sentences) expect(matchIntent(sentence), sentence).toEqual(intent);
};

describe("matchIntent", () => {
  it("leaves questions about the organizations to the commander, also those that sound like a page", () => {
    expectAll([
      "Status report.", "status", "What's the status?", "How are we doing?", "What's going on right now?", "Brief me.",
      "How many agents are running?", "How much have we spent this month?", "Any pending approvals?",
      "What needs me?", "What needs my attention?", "Does anything need me?", "What's waiting for me?", "Anything for me?",
      "Who are you?", "What is your name?",
    ], null);
  });

  it("opens pages", () => {
    const open = (page: PageId): LocalIntent => ({ kind: "open", page });
    expectAll(["Open tasks.", "Show me my tasks", "Go to the tasks page", "tasks", "Could you open the task list please?"], open("tasks"));
    expectAll(["Show agents", "Show me all the agents", "I want to see the agents", "Open the team"], open("agents"));
    expectAll(["Go to settings.", "Open the settings page"], open("settings"));
    expectAll(["Go home", "Take me home", "Let's go home", "Open the dashboard", "Go back to the main screen", "Return to the command centre"], open("home"));
    // The org chart address leads to the agents, so the menu lists it as a name of theirs.
    expectAll(["Open the org chart"], open("agents"));
    expectAll(["Go back", "Back", "Previous page"], { kind: "back" });
  });

  it("finds every page by every one of its names", () => {
    for (const id of Object.keys(PAGES) as PageId[]) {
      for (const name of PAGES[id].names) expect(matchIntent(`open the ${name}`), name).toEqual({ kind: "open", page: id });
    }
  });

  it("switches persona and interface", () => {
    expectAll(["Switch to Ultron", "Please switch over to Altron.", "Ultron mode", "I want to talk to Ultron", "Use the Ultron voice"], { kind: "persona", persona: "ultron" });
    expectAll(["Switch back to Wisp", "Bring back Wisp"], { kind: "persona", persona: "wisp" });
    expectAll(["Change your voice", "Switch persona"], { kind: "persona", persona: null });
    // Opening the name is the commander's own page, not a change of persona.
    expectAll(["Open Ultron", "Show me Wisp", "Open your soul", "Show me your instructions", "Open your memory"], { kind: "open", page: "commander" });
    expectAll(["Classic view", "Switch to the classic view.", "Go back to the classic interface", "Switch to classic", "Exit command mode"], { kind: "interface", mode: "classic" });
    expectAll(["Command view", "Switch to the command interface"], { kind: "interface", mode: "command" });
  });

  it("knows what the engine's recogniser makes of short commands", () => {
    expectAll(["Opened tasks."], { kind: "open", page: "tasks" });
    expectAll(["Switched to Whisp.", "Switch the wisp"], { kind: "persona", persona: "wisp" });
    expectAll(["Switched to Altrin."], { kind: "persona", persona: "ultron" });
    expectAll(["Mute yourself, huh?"], { kind: "speak-replies", on: false });
    expectAll(["Switched to the new design", "Switch the design to dark"], null);
  });

  it("tells the time and date", () => {
    expectAll(["What time is it?", "What's the time?", "Tell me the time", "What time is it now?"], { kind: "time" });
    expectAll(["What's the date today?", "What day is it?", "What's today's date?"], { kind: "date" });
  });

  it("covers its own settings and small talk", () => {
    expectAll(["Open onboarding", "Open the setup", "Create my first agent"], { kind: "setup" });
    expectAll(["Create a company", "Set up my organisation", "New organization"], { kind: "create", what: "organization" });
    expectAll(["Stop listening", "Turn off hands-free"], { kind: "hands-free", on: false });
    expectAll(["Start listening", "Turn on hands free mode"], { kind: "hands-free", on: true });
    expectAll(["Mute yourself"], { kind: "speak-replies", on: false });
    expectAll(["Speak up", "A bit louder please"], { kind: "volume", direction: "up" });
    expectAll(["Speak more slowly"], { kind: "pace", direction: "down" });
    expectAll(["What can you do?", "Help"], { kind: "help" });
    expectAll(["Good morning", "Are you there?"], { kind: "greeting" });
    expectAll(["Thank you very much", "Okay, thanks."], { kind: "thanks" });
  });

  it("leaves real requests to the commander", () => {
    expectAll([
      "Open a task for fixing the login bug", "Open tasks for the launch", "Show me the agents that failed last night",
      "Show me the blocked tasks and reassign them", "What's the status of the login task?", "Report the bug to Ana",
      "What needs to be done before the launch?", "Time to ship it", "Stop the deployment", "Cancel the meeting with Ana",
      "The settings page is broken", "Go to the customer and ask about the invoice", "Switch to the new design",
      "Switch the agent to a cheaper model", "Set a goal for this week", "Thanks, now write the summary", "Hire a designer",
      "Create a company profile for Acme", "How many agents should we hire?", "What time is the meeting?", "What did Wisp say?",
      "Give me a summary", "Back up the database", "Date the document", "Open tasks. Then create one for the login bug.",
      "Ultron", "", "?",
    ], null);
  });

  it("treats one word as an answer when the commander asked something", () => {
    expect(matchIntent("Settings", { answering: true })).toBeNull();
    expect(matchIntent("Org chart", { answering: true })).toBeNull();
    expect(matchIntent("Open settings", { answering: true })).toEqual({ kind: "open", page: "settings" });
  });
});

describe("matchConsent", () => {
  it("recognises yes and no, and nothing else", () => {
    for (const text of ["Yes.", "Yes, please", "Yes, please uh.", "Go ahead", "Sure", "Okay, sir"]) expect(matchConsent(text), text).toBe(true);
    for (const text of ["No.", "Not now", "No, thank you"]) expect(matchConsent(text), text).toBe(false);
    for (const text of ["Yes, and then hire a designer", "What for?"]) expect(matchConsent(text), text).toBeNull();
  });
});
