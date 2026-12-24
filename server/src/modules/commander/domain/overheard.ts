/** What the model answers when words without its name were meant for somebody else. */
export const NOT_FOR_ME = "[not for me]";

const words = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
/** Models like to add a reason. */
const beginsWithIt = (text: string) => text.trimStart().toLowerCase().startsWith(NOT_FOR_ME);

/** The answer so far may still turn out to be `NOT_FOR_ME`, so nobody may see it yet. */
export const mayBeNotForMe = (text: string): boolean => beginsWithIt(text) || words(NOT_FOR_ME).startsWith(words(text));

/** The complete answer is `NOT_FOR_ME`. One without a single word says as much. */
export const isNotForMe = (text: string): boolean => beginsWithIt(text) || ["", words(NOT_FOR_ME)].includes(words(text));

const ASKS = /\?["'”’)*_]*\s*$/;
/** "Okay" and "sure" are not here: they begin as many remarks to somebody else as they begin answers. */
const YES = /^(?:yes|yeah|yep|yup|do (?:it|that|so)|please do|go ahead|of course|certainly|absolutely|by all means)\b/i;

/** The words begin with a yes to what the commander asked at the end of `answer`. */
export const agrees = (answer: string, text: string): boolean => ASKS.test(answer) && YES.test(text.trimStart());
