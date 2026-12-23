import { describe, expect, it } from "vitest";
import { matchWakeWord, withinOneEdit } from "./wake-word";

const jarvis = (text: string) => matchWakeWord(text, "jarvis")?.command ?? null;
const ultron = (text: string) => matchWakeWord(text, "ultron")?.command ?? null;

describe("matchWakeWord", () => {
  it("strips the name from the start of a command", () => {
    expect(jarvis("Jarvis, open the tasks.")).toBe("Open the tasks.");
    expect(jarvis("jarvis what needs me")).toBe("What needs me");
    expect(jarvis("Hey Jarvis, status report")).toBe("Status report");
    expect(jarvis("Okay, so, Jarvis. What time is it?")).toBe("What time is it?");
    expect(jarvis("Jarvis, Jarvis, are you there?")).toBe("Are you there?");
  });

  it("returns an empty command when only the name was said", () => {
    expect(jarvis("Jarvis.")).toBe("");
    expect(jarvis("Hey, Jarvis!")).toBe("");
  });

  it("keeps a greeting when there is nothing else to answer", () => {
    expect(jarvis("Good morning, Jarvis.")).toBe("Good morning");
    expect(jarvis("Good morning, Jarvis. What needs me?")).toBe("What needs me?");
  });

  it("accepts common mishearings, but only at the start", () => {
    for (const heard of ["Jervis, status", "Travis, status", "Javis, status", "Jarvish, status", "Jar vis, status"]) {
      expect(jarvis(heard)).toBe("Status");
    }
    for (const heard of ["Ultron, status", "Altron, status", "Ultra on, status", "Ul tron, status"]) {
      expect(ultron(heard)).toBe("Status");
    }
    expect(jarvis("Did you hear from Jarvish about it")).toBeNull();
  });

  it("knows the ways the engine's recogniser writes it", () => {
    expect(jarvis("Hay Jarvis status report.")).toBe("Status report.");
    expect(jarvis("Jarvez.")).toBe("");
    expect(ultron("Old Ron.")).toBe("");
    expect(jarvis("Hey Jarvis' status report.")).toBe("Status report.");
    // "Ultron, status report", run together.
    expect(ultron("Hey Ultron's status report.")).toBe("Status report.");
    expect(ultron("Ultron's voice is good")).toBeNull();
    expect(jarvis("What time is it, Javis?")).toBe("What time is it?");
    expect(ultron("What time is it Altran?")).toBe("What time is it?");
    expect(ultron("What time is it? Ultren.")).toBe("What time is it?");
    for (const sentence of ["I had lunch with Javis", "Thanks Travis", "That is a job for Jervis"]) expect(jarvis(sentence)).toBeNull();
  });

  it("accepts the name after the request, set off by commas, or after another sentence", () => {
    expect(jarvis("What's the status, Jarvis?")).toBe("What's the status?");
    expect(jarvis("what is the status jarvis")).toBe("What is the status");
    expect(jarvis("Open the tasks, Jarvis, please.")).toBe("Open the tasks, please.");
    expect(jarvis("That one is done. Jarvis, open the tasks.")).toBe("Open the tasks.");
  });

  it("ignores talk about the assistant and talk that never names it", () => {
    expect(jarvis("I was talking to Jarvis")).toBeNull();
    expect(jarvis("Have you seen what Jarvis can do these days")).toBeNull();
    expect(jarvis("Jarvis's voice is good")).toBeNull();
    expect(jarvis("The service is down again")).toBeNull();
    expect(jarvis("Open the tasks")).toBeNull();
    expect(jarvis("")).toBeNull();
  });

  it("answers only to the current persona", () => {
    expect(jarvis("Ultron, status")).toBeNull();
    expect(ultron("Jarvis, status")).toBeNull();
  });
});

describe("withinOneEdit", () => {
  it("allows one insertion, deletion, change or swap", () => {
    expect(withinOneEdit("jarvis", "jervis")).toBe(true);
    expect(withinOneEdit("javis", "jarvis")).toBe(true);
    expect(withinOneEdit("jravis", "jarvis")).toBe(true);
    expect(withinOneEdit("jarviss", "jarvis")).toBe(true);
    expect(withinOneEdit("davis", "jarvis")).toBe(false);
    expect(withinOneEdit("service", "jarvis")).toBe(false);
  });
});
