import type { CommanderExchange } from "@paperclipai/shared";
import { describe, expect, it } from "vitest";
import { messageFrame, serverReport, spokenTime, systemPrompt } from "./frame.js";

const now = new Date("2026-12-24T10:10:00.000Z");

describe("what the model hears", () => {
  it("says the time with weekday and zone", () => {
    expect(spokenTime(now, "Asia/Karachi")).toBe("Thursday 24 December 2026, 15:10, Pakistan Standard Time");
  });

  it("puts each file under its own name", () => {
    expect(systemPrompt([{ path: "wisp/SOUL.md", content: "# Wisp\n\n" }, { path: "AGENTS.md", content: "Rules" }]))
      .toBe("# wisp/SOUL.md\n\n# Wisp\n\n\n# AGENTS.md\n\nRules\n");
  });

  it("frames a question in a fixed order, with the operator's words last", () => {
    expect(messageFrame({
      persona: "wisp", now, timeZone: "Asia/Karachi", history: [], onScreen: "Acme, page /ACM/issues", situation: "Acme (ACM): all quiet.",
      outcomes: ["The operator did not agree to: Delete the project Website in Acme. It was not carried out."], words: "How are things?", carriedOut: [],
    })).toBe([
      "[Thursday 24 December 2026, 15:10, Pakistan Standard Time]",
      "[On screen: Acme, page /ACM/issues]",
      "[Situation of all organizations]\nAcme (ACM): all quiet.",
      "[The operator did not agree to: Delete the project Website in Acme. It was not carried out.]",
      "",
      "The operator says:\nHow are things?",
    ].join("\n"));
  });

  it("tells whoever takes over the conversation that the answers before are not its own", () => {
    const earlier: CommanderExchange = {
      id: "e", persona: "wisp", question: "Who are you?", answer: "I am Wisp.", status: "done", steps: [], confirmations: [], failure: null, companyId: null,
      startedAt: now.toISOString(), finishedAt: now.toISOString(),
    };
    const next = { now, history: [earlier], onScreen: null, situation: null, outcomes: [], words: "And who are you?", carriedOut: [] };
    expect(messageFrame({ ...next, persona: "ultron" })).toContain("Wisp: I am Wisp.\n[End of what was said before. The answers of Wisp are not yours: you are Ultron.]");
    expect(messageFrame({ ...next, persona: "wisp" })).toContain("Wisp: I am Wisp.\n[End of what was said before]");
  });

  it("says of words without the name that they may have been meant for somebody else", () => {
    const message = messageFrame({ persona: "wisp", now, timeZone: "Asia/Karachi", history: [], onScreen: null, situation: null, outcomes: [], words: "And Friday?", doubtful: true, carriedOut: [] });
    expect(message).toContain("without your name");
    expect(message).toContain("answer with exactly [not for me]");
    expect(message.endsWith("\nAnd Friday?")).toBe(true);
    expect(message).not.toContain("The operator says:");
    expect(message).toContain("not change anything");
    // A yes to its own question is what such a change waits for.
    expect(messageFrame({ persona: "wisp", now, history: [], onScreen: null, situation: null, outcomes: [], words: "Yes, do.", doubtful: true, agreed: true, carriedOut: [] })).not.toContain("not change anything");
  });

  it("writes the report itself from what was carried out", () => {
    expect(serverReport([
      { action: "Pause Friday in Acme?", outcome: "done", message: null },
      { action: "Delete the project Website in Acme?", outcome: "failed", message: "Only owners can delete projects." },
      { action: "Delete the project Shop in Acme?", outcome: "skipped", message: null },
    ])).toBe("Done: Pause Friday in Acme. Failed: Delete the project Website in Acme. Only owners can delete projects. Not carried out after that failure: Delete the project Shop in Acme.");
  });
});
