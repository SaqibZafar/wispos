import { describe, expect, it } from "vitest";
import { comparableWords, withoutEcho } from "./own-voice";

const words = (text: string) => comparableWords(text).map(({ plain }) => plain).join(" ");

describe("comparableWords", () => {
  it("writes numbers the same way, whether they were read or heard", () => {
    for (const [written, heard] of [
      ["$218.40, out of $600 budgeted", "two hundred eighteen dollars forty out of six hundred dollars budgeted"],
      ["$218.40", "two hundred and eighteen dollars forty"],
      ["above 50,000 rows", "above fifty thousand rows"],
      ["It's 2:58 am", "it's two fifty eight AM"],
      ["1,204,016 tokens at 62%", "one million two hundred and four thousand and sixteen tokens at sixty two percent"],
      ["1 of 3", "one of three"],
      ["Version 3.5", "version three point five"],
    ]) expect(words(heard!), written).toBe(words(written!));
    expect(words("two agents and three tasks")).toBe("2 agents and 3 tasks");
  });
});

describe("withoutEcho", () => {
  const spoken = "3 agents are running; 1 is paused and 1 needs help. 11 tasks are open, 2 of them blocked. Spending this month is $218.40, out of $600 budgeted.";

  it("removes the assistant's own words, also when some are misheard", () => {
    for (const heard of [
      "Three", "Three agents.", "Three agents are running.", "Spending this.", "eleven tasks are open free of them blocked",
      "Three agents are runn", "Three agents are running. One is pause an one", "eleven tasks are open to of then block",
      "Three agents are running. One is paused and one needs help. Eleven tasks are open. Two of them blocked spending this month is two hundred eighteen dollars forty",
    ]) expect(withoutEcho(heard, spoken), heard).toBe("");
  });

  it("keeps what the operator says after them", () => {
    expect(withoutEcho("Three agents are running. One is Jarvis stop.", spoken)).toBe("Jarvis stop.");
    expect(withoutEcho("eleven tasks are open what about the release", spoken)).toBe("what about the release");
    expect(withoutEcho("Three agents are running. Is that all?", spoken)).toBe("Is that all?");
  });

  it("leaves the operator's words alone, even with a few in common", () => {
    for (const heard of ["which three are blocked", "which tasks are blocked", "two agents", "show me which tasks are open", "open them", "who spent the two hundred dollars"]) {
      expect(withoutEcho(heard, spoken), heard).toBe(heard);
    }
    expect(withoutEcho("anything", "")).toBe("anything");
  });
});
