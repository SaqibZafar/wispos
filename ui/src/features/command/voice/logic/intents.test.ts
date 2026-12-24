import { describe, expect, it } from "vitest";
import { matchConsent, matchIntent, PAGES, type LocalIntent, type PageId } from "./intents";

const expectAll = (sentences: readonly string[], intent: LocalIntent | null) => {
  for (const sentence of sentences) expect(matchIntent(sentence), sentence).toEqual(intent);
};

describe("matchIntent", () => {
  it("answers status questions", () => {
    expectAll([
      "Status report.", "status", "Give me a status report, please.", "Can you give me the full status?", "What's the status?", "Sitrep",
      "How are we doing?", "How's the company doing?", "What's going on right now?", "Brief me.",
    ], { kind: "status", focus: "all" });
    expectAll(["How many agents are running?", "Which agents are running right now?", "Who's working?"], { kind: "status", focus: "agents" });
    expectAll(["How many tasks are open?", "How many blocked tasks are there?"], { kind: "status", focus: "tasks" });
    expectAll(["How much have we spent this month?", "What's our spend?"], { kind: "status", focus: "spend" });
    expectAll(["Any pending approvals?", "How many approvals are pending?"], { kind: "status", focus: "approvals" });
  });

  it("knows what is waiting for the operator", () => {
    expectAll([
      "What needs me?", "What needs my attention?", "Does anything need me?", "What requires my approval?", "What's waiting for me?",
      "What do I need to decide?", "Anything for me?",
    ], { kind: "attention" });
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
    expectAll(["Switch back to Jarvis", "Bring back Jarvis"], { kind: "persona", persona: "jarvis" });
    expectAll(["Change your voice", "Switch persona"], { kind: "persona", persona: null });
    expectAll(["Classic view", "Switch to the classic view.", "Go back to the classic interface", "Switch to classic", "Exit command mode"], { kind: "interface", mode: "classic" });
    expectAll(["Command view", "Switch to the command interface"], { kind: "interface", mode: "command" });
  });

  it("knows what the engine's recogniser makes of short commands", () => {
    expectAll(["Opened tasks."], { kind: "open", page: "tasks" });
    expectAll(["Switched to Javis.", "Switch the jarvis"], { kind: "persona", persona: "jarvis" });
    expectAll(["Switched to Altrin."], { kind: "persona", persona: "ultron" });
    expectAll(["Status repawn."], { kind: "status", focus: "all" });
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
    expectAll(["Who are you?"], { kind: "identity" });
    expectAll(["Good morning", "Are you there?"], { kind: "greeting" });
    expectAll(["Thank you very much", "Okay, thanks."], { kind: "thanks" });
  });

  it("leaves real requests to the agent", () => {
    expectAll([
      "Open a task for fixing the login bug", "Open tasks for the launch", "Show me the agents that failed last night",
      "Show me the blocked tasks and reassign them", "What's the status of the login task?", "Report the bug to Ana",
      "What needs to be done before the launch?", "Time to ship it", "Stop the deployment", "Cancel the meeting with Ana",
      "The settings page is broken", "Go to the customer and ask about the invoice", "Switch to the new design",
      "Switch the agent to a cheaper model", "Set a goal for this week", "Thanks, now write the summary", "Hire a designer",
      "Create a company profile for Acme", "How many agents should we hire?", "What time is the meeting?", "What did Jarvis say?",
      "Give me a summary", "Back up the database", "Date the document", "Open tasks. Then create one for the login bug.",
      "Ultron", "", "?",
    ], null);
  });

  it("treats one word as an answer when the agent asked something", () => {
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
