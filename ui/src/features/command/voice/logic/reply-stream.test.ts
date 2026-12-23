import { describe, expect, it } from "vitest";
import type { TranscriptEntry } from "@/adapters";
import { replySegments, speakWhileWriting, type RemarkPace } from "./reply-stream";
import { SpokenLedger } from "./speech-text";

const ts = "2026-12-24T10:00:00Z";
const says = (text: string, over: Partial<Extract<TranscriptEntry, { kind: "assistant" }>> = {}): TranscriptEntry => ({ kind: "assistant", ts, text, ...over });
const tool: TranscriptEntry = { kind: "tool_call", ts, name: "read", input: {} };

describe("replySegments", () => {
  it("joins the pieces of one message and separates messages", () => {
    expect(replySegments([
      { kind: "thinking", ts, text: "Hm." }, says("Let me ", { delta: true }), says("look.", { delta: true }), tool, says("Found it. ", { delta: true }), says("Two", { delta: true }),
    ])).toEqual([
      { text: "Let me look.", closed: true, final: false }, { text: "Found it. Two", closed: false, final: false },
    ]);
  });

  it("replaces announced pieces with the finished message", () => {
    expect(replySegments([
      says("Two tas", { delta: true, itemId: "m1", channel: "final" }), says("Two tasks.", { itemId: "m1", channel: "final" }), says("  "),
    ])).toEqual([{ text: "Two tasks.", closed: true, final: true }]);
  });
});

describe("speakWhileWriting", () => {
  const speak = (entries: TranscriptEntry[], state: { ledger: SpokenLedger; pace: RemarkPace }, now: number) => {
    const said = speakWhileWriting(replySegments(entries), state.ledger, state.pace, now);
    said.forEach((sentence) => state.ledger.add(sentence));
    return said;
  };

  it("speaks each sentence once, as soon as it is complete", () => {
    const state = { ledger: new SpokenLedger(), pace: { spoken: 0, lastAt: 0 } };
    expect(speak([says("Two tasks are", { delta: true })], state, 0)).toEqual([]);
    expect(speak([says("Two tasks are blocked. Both wait", { delta: true })], state, 1)).toEqual(["Two tasks are blocked."]);
    expect(speak([says("Two tasks are blocked. Both wait for you. ", { delta: true })], state, 2)).toEqual([]);
    expect(speak([says("Two tasks are blocked. Both wait for you. Shall", { delta: true })], state, 3)).toEqual(["Both wait for you."]);
  });

  it("speaks the first remark, then spaces them out, but never holds back an answer", () => {
    const state = { ledger: new SpokenLedger(), pace: { spoken: 0, lastAt: 0 } };
    const first = [says("I will check the tasks."), tool];
    expect(speak(first, state, 1_000)).toEqual(["I will check the tasks."]);
    const second = [...first, says("Now the budget."), tool];
    expect(speak(second, state, 3_000)).toEqual([]);
    const third = [...second, says("And the approvals."), tool];
    expect(speak(third, state, 20_000)).toEqual(["And the approvals."]);
    expect(speak([...third, says("One is late. One is blocked. One is fine.")], state, 21_000)).toEqual(["One is late.", "One is blocked.", "One is fine."]);
    expect(speak([...third, says("All done.", { channel: "final" })], state, 22_000)).toEqual(["All done."]);
  });

  it("stops after the first few sentences of a long answer", () => {
    const state = { ledger: new SpokenLedger(), pace: { spoken: 0, lastAt: 0 } };
    expect(speak([says("One. Two. Three. Four. Five. Six. Seven.")], state, 0)).toEqual(["One.", "Two.", "Three.", "Four."]);
  });
});
