import { describe, expect, it } from "vitest";
import { matchWakeWord, withinOneEdit } from "./wake-word";

const wisp = (text: string) => matchWakeWord(text, "wisp")?.command ?? null;
const ultron = (text: string) => matchWakeWord(text, "ultron")?.command ?? null;

describe("matchWakeWord", () => {
  it("strips the name from the start of a command", () => {
    expect(wisp("Wisp, open the tasks.")).toBe("Open the tasks.");
    expect(wisp("wisp what needs me")).toBe("What needs me");
    expect(wisp("Hey Wisp, status report")).toBe("Status report");
    expect(wisp("Okay, so, Wisp. What time is it?")).toBe("What time is it?");
    expect(wisp("Wisp, Wisp, are you there?")).toBe("Are you there?");
  });

  it("returns an empty command when only the name was said", () => {
    expect(wisp("Wisp.")).toBe("");
    expect(wisp("Hey, Wisp!")).toBe("");
  });

  it("keeps a greeting when there is nothing else to answer", () => {
    expect(wisp("Good morning, Wisp.")).toBe("Good morning");
    expect(wisp("Good morning, Wisp. What needs me?")).toBe("What needs me?");
  });

  it("accepts common mishearings, but only at the start", () => {
    for (const heard of ["Whisp, status", "Whisper, status", "Wisper, status", "Wisps, status", "Whi sp, status", "WSP, status"]) {
      expect(wisp(heard)).toBe("Status");
    }
    for (const heard of ["Ultron, status", "Altron, status", "Ultra on, status", "Ul tron, status"]) {
      expect(ultron(heard)).toBe("Status");
    }
    expect(wisp("Did you hear from Wisps about it")).toBeNull();
  });

  it("knows the ways the engine's recogniser writes it", () => {
    expect(wisp("Hay Wisp status report.")).toBe("Status report.");
    expect(wisp("Whisper what needs me.")).toBe("What needs me.");
    expect(wisp("Whisp asked the chief executive for the number.")).toBe("Asked the chief executive for the number.");
    expect(wisp("Hey Wesp.")).toBe("");
    expect(wisp("Hullo wisp.")).toBe("Hullo");
    expect(wisp("Hey WispOS, what needs me?")).toBe("What needs me?");
    expect(wisp("WispOS is the app I use")).toBeNull();
    expect(wisp("Add a task in WispOS")).toBeNull();
    expect(ultron("Old Ron.")).toBe("");
    expect(wisp("Hey Wisp' status report.")).toBe("Status report.");
    // "Ultron, status report", run together.
    expect(ultron("Hey Ultron's status report.")).toBe("Status report.");
    expect(ultron("Ultron's voice is good")).toBeNull();
    expect(wisp("What time is it, Whisp?")).toBe("What time is it?");
    expect(wisp("What needs me wisper.")).toBe("What needs me.");
    expect(ultron("What time is it Altran?")).toBe("What time is it?");
    expect(ultron("What time is it? Ultren.")).toBe("What time is it?");
    for (const sentence of ["I had lunch with Whisp", "She said it in a whisper", "He never whispers", "It was only a wisp"]) expect(wisp(sentence)).toBeNull();
  });

  it("knows the short name when it is all that was said, whatever ending it was given", () => {
    for (const heard of ["Wispen", "Hey Wisbern.", "He whispered.", "Hey Whi", "Whisb.", "Whispers"]) expect(wisp(heard)).toBe("");
    for (const heard of ["West.", "Wise.", "Hey, wish", "Whistle", "He whispered it to me"]) expect(wisp(heard)).toBeNull();
  });

  it("accepts the name after the request, set off by commas, or after another sentence", () => {
    expect(wisp("What's the status, Wisp?")).toBe("What's the status?");
    expect(wisp("what is the status wisp")).toBe("What is the status");
    expect(wisp("Open the tasks, Wisp, please.")).toBe("Open the tasks, please.");
    expect(wisp("That one is done. Wisp, open the tasks.")).toBe("Open the tasks.");
  });

  it("ignores talk about the assistant and talk that never names it", () => {
    expect(wisp("I was talking to Wisp")).toBeNull();
    expect(wisp("Have you seen what Wisp can do these days")).toBeNull();
    expect(wisp("Wisp's voice is good")).toBeNull();
    expect(wisp("The service is down again")).toBeNull();
    expect(wisp("Open the tasks")).toBeNull();
    expect(wisp("")).toBeNull();
  });

  it("answers only to the current persona", () => {
    expect(wisp("Ultron, status")).toBeNull();
    expect(ultron("Wisp, status")).toBeNull();
  });
});

describe("withinOneEdit", () => {
  it("allows one insertion, deletion, change or swap", () => {
    expect(withinOneEdit("ultron", "altron")).toBe(true);
    expect(withinOneEdit("ulton", "ultron")).toBe(true);
    expect(withinOneEdit("utlron", "ultron")).toBe(true);
    expect(withinOneEdit("ultrons", "ultron")).toBe(true);
    expect(withinOneEdit("elton", "ultron")).toBe(false);
    expect(withinOneEdit("neutron", "ultron")).toBe(false);
  });
});
