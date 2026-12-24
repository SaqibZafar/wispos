import { describe, expect, it } from "vitest";
import { planReply, sayWhileWriting, speechSentences, SpokenLedger } from "./speech-text";

describe("speechSentences", () => {
  it("splits sentences without being fooled by abbreviations, numbers or versions", () => {
    expect(speechSentences("It works. Does it? Yes! Version 3.5.1 is out, e.g. for Dr. Smith at 5.30 today. Done.")).toEqual([
      "It works.", "Does it?", "Yes!", "Version 3.5.1 is out, e.g. for Dr. Smith at 5.30 today.", "Done.",
    ]);
    expect(speechSentences('He said "stop." Then he left.')).toEqual(['He said "stop."', "Then he left."]);
  });

  it("turns headings and lists into sentences", () => {
    expect(speechSentences("## Plan\n\nThree steps:\n\n1. Fix the login\n2. **Test** it\n- [x] Ship it\n\nThat is all")).toEqual([
      "Plan", "Three steps:", "Fix the login", "Test it", "Ship it", "That is all",
    ]);
  });

  it("joins wrapped lines but not separate thoughts", () => {
    expect(speechSentences("The build passed and\nthe tests are green.\nNext up is the release")).toEqual([
      "The build passed and the tests are green.", "Next up is the release",
    ]);
    expect(speechSentences("Status: green\nOwner: Ana")).toEqual(["Status: green", "Owner: Ana"]);
  });

  it("drops code blocks, tables, images, rules and comments", () => {
    expect(speechSentences("Run this:\n\n```sh\npnpm build. And more.\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n---\n\n![Chart](x.png) <!-- note --> Then wait.")).toEqual([
      "Run this:", "Then wait.",
    ]);
  });

  it("reads links by their label", () => {
    expect(speechSentences("See [the plan. Version 2](https://a.example/x_(1)) or <https://b.example>.")).toEqual([
      "See the plan. Version 2 or https://b.example.",
    ]);
  });

  it("reads short code and leaves long code on screen", () => {
    expect(speechSentences("Open `src/app/main_view.ts` and set `maxRetries`, then run `pnpm -r typecheck && pnpm build`.")).toEqual([
      "Open main_view.ts and set maxRetries, then run the code on screen.",
    ]);
  });

  it("leaves symbols that carry meaning to the engine", () => {
    const text = "Spent **$1,240.50** (62%) on PAP-12 & #7 → ~2 of <5 left, > 3 done.";
    expect(speechSentences(text)).toEqual([text.replaceAll("**", "")]);
  });

  it("only adds to its answer while the text arrives", () => {
    const reply = [
      "Good news. The **release is out. Really**, see [the notes. All of them](https://x.example/n).", "",
      "## What changed", "- Login is faster. Much faster", "- `a. b` is gone", "  and so is c", "", "```ts", "const a = 1. ;", "```", "",
      "1. First thing", "2. Second thing. With detail", "", "Status: ok", "Owner: Ana", "| a. b | c |", "|---|---|", "", "Dr. Smith agrees, i.e. yes. Bye",
    ].join("\n");
    const whole = speechSentences(reply);
    expect(whole.length).toBeGreaterThan(8);
    for (let length = 0; length <= reply.length; length += 1) {
      const partial = speechSentences(reply.slice(0, length), false);
      expect(whole.slice(0, partial.length), reply.slice(0, length)).toEqual(partial);
    }
  });

  it("returns nothing for text with nothing to say", () => {
    for (const text of ["", "   ", "```\ncode\n```", "---", "🎉"]) expect(speechSentences(text)).toEqual([]);
  });
});

describe("planReply", () => {
  const sentences = (count: number) => Array.from({ length: count }, (_value, index) => `Sentence ${index + 1}.`);

  it("reads a short reply in full and only the start of a long one", () => {
    expect(planReply(sentences(5), new SpokenLedger(), true)).toEqual({ speak: sentences(5), more: false });
    expect(planReply(sentences(9), new SpokenLedger(), true)).toEqual({ speak: sentences(4), more: true });
  });

  it("never repeats what was already said while the reply was arriving", () => {
    const ledger = new SpokenLedger();
    const first = planReply(sentences(2), ledger, false);
    expect(first).toEqual({ speak: sentences(2), more: false });
    first.speak.forEach((sentence) => ledger.add(sentence));
    expect(planReply(sentences(2), ledger, false).speak).toEqual([]);
    expect(planReply(sentences(3), ledger, true)).toEqual({ speak: ["Sentence 3."], more: false });
    expect(planReply(sentences(8), ledger, true)).toEqual({ speak: ["Sentence 3.", "Sentence 4."], more: true });
  });
});

describe("sayWhileWriting", () => {
  const speak = (text: string, ledger: SpokenLedger) => {
    const said = sayWhileWriting(text, ledger);
    said.forEach((sentence) => ledger.add(sentence));
    return said;
  };

  it("speaks each sentence once, as soon as it is complete", () => {
    const ledger = new SpokenLedger();
    expect(speak("Two tasks are", ledger)).toEqual([]);
    expect(speak("Two tasks are blocked. Both wait", ledger)).toEqual(["Two tasks are blocked."]);
    expect(speak("Two tasks are blocked. Both wait for you. ", ledger)).toEqual([]);
    expect(speak("Two tasks are blocked. Both wait for you. Shall", ledger)).toEqual(["Both wait for you."]);
  });

  it("stops after the first few sentences of a long answer", () => {
    expect(speak("One. Two. Three. Four. Five. Six. Seven. ", new SpokenLedger())).toEqual(["One.", "Two.", "Three.", "Four."]);
  });
});
