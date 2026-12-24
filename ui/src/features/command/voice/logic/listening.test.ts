import { describe, expect, it } from "vitest";
import { decideUtterance, isStopPhrase, stopOrder, levelsOverEcho, readPartial, type HeardUtterance } from "./listening";

const hear = (text: string, over: Partial<HeardUtterance> = {}) => decideUtterance({
  text, persona: "wisp", held: false, inConversation: false, overSpeech: false, expectsAnswer: false, busy: false, loud: false, spokenMeanwhile: "", ...over,
});

describe("decideUtterance", () => {
  it("ignores hands-free talk that is not addressed to the persona", () => {
    expect(hear("Open the tasks.")).toEqual({ kind: "ignore" });
    expect(hear("Ultron, open the tasks.")).toEqual({ kind: "ignore" });
  });

  it("takes a request that names the persona, without the name", () => {
    expect(hear("Wisp, open the tasks.")).toEqual({ kind: "command", text: "Open the tasks.", named: true });
    expect(hear("Wisp?")).toEqual({ kind: "attention" });
  });

  it("does not need the name shortly after a reply or while the button is held", () => {
    expect(hear("And what needs me?", { inConversation: true })).toEqual({ kind: "command", text: "And what needs me?", named: false });
    expect(hear("open the tasks", { held: true })).toEqual({ kind: "command", text: "Open the tasks", named: true });
    expect(hear("Wisp, open the tasks", { held: true })).toEqual({ kind: "command", text: "Open the tasks", named: true });
  });

  it("does not answer breaths and nods in the follow-up window, unless it asked", () => {
    for (const text of ["um", "You", "Thank you.", "Okay."]) expect(hear(text, { inConversation: true })).toEqual({ kind: "ignore" });
    expect(hear("Yes.", { inConversation: true, expectsAnswer: true })).toEqual({ kind: "command", text: "Yes.", named: false });
    expect(hear("Thank you, Wisp.")).toEqual({ kind: "command", text: "Thank you.", named: true });
  });

  it("stops at once, with or without the name, but only when there is something to stop", () => {
    expect(hear("Stop.", { busy: true })).toEqual({ kind: "stop" });
    expect(hear("Be quiet, please.", { busy: true })).toEqual({ kind: "stop" });
    expect(hear("Wisp, cancel that.")).toEqual({ kind: "stop" });
    expect(hear("Stop.")).toEqual({ kind: "ignore" });
    expect(hear("Wisp, cancel the meeting with Ana.")).toEqual({ kind: "command", text: "Cancel the meeting with Ana.", named: true });
  });

  it("takes “never mind” for an answer to a question, and only then", () => {
    expect(hear("Never mind.", { inConversation: true, expectsAnswer: true })).toEqual({ kind: "stop" });
    expect(hear("Never mind.", { inConversation: true })).toEqual({ kind: "ignore" });
    expect(hear("Never mind.", { expectsAnswer: true })).toEqual({ kind: "ignore" });
  });

  it("takes a single word over its own voice as a stop, however it was understood", () => {
    const spokenMeanwhile = "Two agents are running and nine tasks are open.";
    const over = { inConversation: true, overSpeech: true, spokenMeanwhile };
    expect(hear("Wisp, it.", over)).toEqual({ kind: "stop" });
    expect(hear("Starburg.", over)).toEqual({ kind: "stop" });
    expect(hear("Louder.", over)).toEqual({ kind: "command", text: "Louder.", named: false });
    expect(hear("Okay.", over)).toEqual({ kind: "ignore" });
    // Said just after it: an answer, or the next request.
    expect(hear("Atlas.", { inConversation: true, spokenMeanwhile })).toEqual({ kind: "command", text: "Atlas.", named: false });
  });

  it("needs the name over a reply until a person was heard", () => {
    const over = { overSpeech: true, busy: true, spokenMeanwhile: "Two agents are running." };
    expect(hear("The ages of a runner.", over)).toEqual({ kind: "ignore" });
    expect(hear("It.", over)).toEqual({ kind: "ignore" });
    // Over before it could be told from an echo, but too loud for one.
    expect(hear("It.", { ...over, loud: true })).toEqual({ kind: "stop" });
    expect(hear("The ages of a runner.", { ...over, loud: true })).toEqual({ kind: "ignore" });
    expect(hear("Wisp, which ones?", over)).toEqual({ kind: "command", text: "Which ones?", named: true });
    expect(hear("Stop.", over)).toEqual({ kind: "stop" });
  });

  it("does not answer its own voice, even when it says its own name", () => {
    const over = { inConversation: true, overSpeech: true, spokenMeanwhile: "I am Wisp. 2 agents are running and 9 tasks are open." };
    expect(hear("I am Wisp two agents are running", over)).toEqual({ kind: "ignore" });
    // The last words are misheard.
    expect(hear("I am Wisp two agents are runny an nice", over)).toEqual({ kind: "ignore" });
    expect(hear("Two agents.", over)).toEqual({ kind: "ignore" });
  });

  it("finds the operator's words behind its own", () => {
    const over = { inConversation: true, overSpeech: true, spokenMeanwhile: "2 agents are running and 9 tasks are open." };
    expect(hear("Wisp, open the tasks", over)).toEqual({ kind: "command", text: "Open the tasks", named: true });
    expect(hear("Two agents are running and poor Wisp open the tasks.", over)).toEqual({ kind: "command", text: "Open the tasks.", named: true });
    for (const text of ["Two agents are running stop.", "Two agents are running and poor stop.", "Two agents are stop and nine tasks are open."]) expect(hear(text, { ...over, busy: true }), text).toEqual({ kind: "stop" });
    expect(hear("Two agents are running Wisp tell them to stop", over)).toEqual({ kind: "command", text: "Tell them to stop", named: true });
    expect(hear("The run was stop because", { ...over, spokenMeanwhile: "The run was stopped because the budget is used up." })).toEqual({ kind: "ignore" });
    expect(hear("Two agents are running which ones are they?", over)).toEqual({ kind: "command", text: "Which ones are they?", named: false });
  });

  it("lets an answer repeat the question", () => {
    const after = { inConversation: true, expectsAnswer: true, spokenMeanwhile: "Shall I open the pending approvals?" };
    expect(hear("Open the pending approvals.", after)).toEqual({ kind: "command", text: "Open the pending approvals.", named: false });
  });
});

describe("readPartial", () => {
  const partial = (text: string, over: Partial<Parameters<typeof readPartial>[0]> = {}) =>
    readPartial({ text, persona: "wisp", inConversation: false, overSpeech: false, spokenMeanwhile: "", ...over });

  it("holds words back until they are clearly for the assistant", () => {
    expect(partial("so I told them").shown).toBe("");
    expect(partial("Wisp what").shown).toBe("Wisp what");
    expect(partial("what about", { inConversation: true }).shown).toBe("What about");
  });

  it("never takes the assistant's own voice for an interruption, though partials end in half a word", () => {
    const over = { inConversation: true, overSpeech: true, spokenMeanwhile: "3 agents are running; 1 is paused and 1 needs help." };
    for (const text of ["Three", "Three agent", "Three agents are runn", "Three agents are running. One is", "Three agents are running. One is poor"]) {
      expect(partial(text, over), text).toEqual({ shown: "", interrupts: false });
    }
  });

  it("stops for the operator's words", () => {
    const over = { inConversation: true, overSpeech: true, spokenMeanwhile: "3 agents are running; 1 is paused and 1 needs help." };
    expect(partial("wait I meant", over)).toEqual({ shown: "Wait I meant", interrupts: true });
    expect(partial("stop", over).interrupts).toBe(true);
    expect(partial("Three agents are running stop", over).interrupts).toBe(true);
    expect(partial("Three agents are running Wisp", over)).toEqual({ shown: "Wisp", interrupts: true });
    expect(partial("Three agents are running Wisp op", over)).toEqual({ shown: "Wisp op", interrupts: true });
    expect(partial("um", over).interrupts).toBe(false);
    // Nobody was heard yet but the assistant itself.
    const unsure = { ...over, inConversation: false };
    expect(partial("the ages of a", unsure)).toEqual({ shown: "", interrupts: false });
    expect(partial("Wisp wait a", unsure).interrupts).toBe(true);
    expect(partial("stop", unsure).interrupts).toBe(true);
  });

  it("does not let other people's talk cut off a reply that begins meanwhile", () => {
    expect(partial("so I told them we are late", { spokenMeanwhile: "Opening your tasks." })).toEqual({ shown: "", interrupts: false });
  });
});

describe("isStopPhrase", () => {
  it("matches whole sentences only", () => {
    for (const text of ["Stop!", "please stop", "Never mind.", "That's enough, thank you", "be quiet now"]) expect(isStopPhrase(text)).toBe(true);
    // What the engine's recogniser often makes of a short "stop".
    expect(isStopPhrase("Stub.")).toBe(true);
    for (const text of ["stop the deployment", "cancel the meeting", "enough about that", "quiet hours"]) expect(isStopPhrase(text)).toBe(false);
  });
});

describe("stopOrder", () => {
  it("tells what is to stop: the voice, the awaited work, whatever the situation says, or all the work", () => {
    const orders = (texts: readonly string[]) => texts.map((text) => stopOrder(text));
    expect(orders(["Stop talking.", "Be quiet", "Silence!", "Enough."])).toEqual(["voice", "voice", "voice", "voice"]);
    expect(orders(["Cancel", "Cancel that.", "Never mind", "Abort", "Forget it", "Stand down"])).toEqual(Array(6).fill("awaited"));
    expect(orders(["Stop.", "Stop it", "Stop that, please"])).toEqual(["situational", "situational", "situational"]);
    expect(orders(["Stop working", "Cancel the request.", "Stop everything"])).toEqual(Array(3).fill("work"));
    // Agents and their runs are the commander's to stop.
    expect(orders(["Stop the deployment", "Cancel the meeting with Ana", "Stop the agents", "Cancel the run."])).toEqual([null, null, null, null]);
  });
});

describe("levelsOverEcho", () => {
  it("counts a voice that stays loud after the output is turned down", () => {
    expect(levelsOverEcho([0.6, 0.5, 0.3, 0.6], 0.6)).toBe(3);
    // A loud echo is still there, but it fell with the output.
    expect(levelsOverEcho([0.42, 0.38, 0.35, 0.4], 0.75)).toBe(0);
    expect(levelsOverEcho([0.25, 0.2], 0.3)).toBe(0);
  });
});
