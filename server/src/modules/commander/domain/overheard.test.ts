import { describe, expect, it } from "vitest";
import { agrees, isNotForMe, mayBeNotForMe } from "./overheard.js";

describe("an answer to words without the name", () => {
  it("is held back as long as it may say that they were for somebody else", () => {
    for (const text of ["", "[", "[not", "Not for", "[not for me]", "[Not for me].", "[not for me] That was the television."]) expect(mayBeNotForMe(text), text).toBe(true);
    for (const text of ["Nothing", "Not today", "Yes", "Not for me to say.", "好的", "\u06c1\u0627\u06ba"]) expect(mayBeNotForMe(text), text).toBe(false);
  });

  it("says so however the model writes it, and also by saying nothing", () => {
    for (const text of ["[not for me]", " [Not for me].\n", "not for me", "[not for me] That was the television.", "", "…"]) expect(isNotForMe(text), text).toBe(true);
    for (const text of ["Not for", "Nothing needs you.", "Not for me to say.", "好的"]) expect(isNotForMe(text), text).toBe(false);
  });
});

describe("a yes to what the commander asked", () => {
  const ASKED = "Friday is paused. Shall I resume it?";

  it("is one that the words begin with", () => {
    for (const words of ["Yes.", "yes, resume it", " Yeah, do that.", "Yep", "Do it.", "Go ahead and resume it.", "Please do.", "Of course."]) expect(agrees(ASKED, words), words).toBe(true);
    for (const words of ["Come on.", "Okay, come on, put that away.", "No.", "Yesterday it worked.", "Resume it.", "Well, yes and no", "Do its sums add up?", ""]) expect(agrees(ASKED, words), words).toBe(false);
  });

  it("needs a question", () => {
    for (const answer of ["Friday is paused.", "", "Shall I? I did."]) expect(agrees(answer, "Yes."), answer).toBe(false);
    for (const answer of ["**Shall I resume it?**", "He asked \"Shall I?\"", "Shall I resume it?\n"]) expect(agrees(answer, "Yes."), answer).toBe(true);
  });
});
