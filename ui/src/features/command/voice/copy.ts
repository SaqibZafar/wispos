import type { PersonaId } from "../contract";

/**
 * Everything the commander says in its own words, here in the page. British
 * English, short enough to listen to, and never a claim that something
 * happened before it did. No line gives the operator a title: how they like to
 * be addressed is in the commander's soul and memory, which these lines do not know.
 */

export interface PersonaCopy {
  /** Only the name was said. */
  attention: readonly string[];
  /** The commander has the request, and nothing of its answer has appeared yet. */
  acknowledge: readonly string[];
  /** It has begun to look something up, so the answer takes a moment. */
  look: readonly string[];
  thanks: readonly string[];
  greeting: (partOfDay: string) => string;
  help: string;
  /** The persona that was asked for is the one speaking. */
  alreadyHere: string;
  /** The other persona was asked for: that is chosen in the settings, which are opening. */
  personaInSettings: (persona: string) => string;
  opening: (label: string) => string;
  /** A page that is switched off or hidden here. */
  notOffered: (label: string) => string;
  back: string;
  classicView: string;
  commandView: string;
  time: (time: string) => string;
  date: (date: string) => string;
  handsFree: (on: boolean) => string;
  speakReplies: (on: boolean) => string;
  adjusted: string;
  atLimit: string;
  openingSetup: string;
  /** No to something offered here. */
  declined: string;
  /** No to the actions that waited for the operator's word. */
  refused: string;
  /** The server refused the operator's word on the actions, which may or may not have been carried out. `back`: some of them wait again. */
  notDecided: (reason: string | null, back: boolean) => string;
  notReady: string;
  /** What was asked for lives in an organisation, and there is none. */
  noCompany: string;
  unread: (reason: string) => string;
  /** A request that went wrong, with its reason. */
  failed: (reason: string | null) => string;
  /** `engine`: the program that thinks for the commander, such as "Claude". */
  signedOut: (engine: string) => string;
  notInstalled: (engine: string) => string;
  /** `until`: in words, or null when unknown. `other`: the other program, when it is on this computer. */
  limitReached: (engine: string, until: string | null, other: string | null) => string;
  /** WispOS itself does not answer. */
  unreachable: string;
  /** The commander only exists on the computer WispOS runs on. */
  notLocal: string;
  /** The server no longer knows the answer that was awaited. */
  lost: string;
  /** Shown while a Stop is being carried out. */
  stopping: string;
  stopped: string;
  stopFailed: (reason: string | null) => string;
  /** The answer came before the Stop could take effect. */
  tooLate: string;
  /** Follows one of these after "Stop everything", which stops the assistant's own work first. */
  agentsToo: string;
  searching: (words: string) => string;
  /** Another organisation is now the current one. */
  switchedTo: (organisation: string) => string;
  /** No page, agent, project or organisation goes by that name. */
  unknownName: (name: string) => string;
  restOnScreen: string;
  onScreen: string;
  notHeard: string;
  sample: string;
}

/** Reasons come from the server with or without a full stop. */
const sentence = (text: string | null) => {
  const trimmed = text?.trim() ?? "";
  return !trimmed ? "" : ` ${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}${/[.!?…]$/.test(trimmed) ? "" : "."}`;
};

const wisp: PersonaCopy = {
  attention: ["Yes?", "At your service.", "I'm listening."],
  acknowledge: ["Right away.", "At once.", "Very good.", "Certainly. One moment."],
  look: ["Let me look.", "One moment.", "Let me see.", "I'll have a look."],
  thanks: ["My pleasure.", "Not at all.", "Always."],
  greeting: (partOfDay) => `Good ${partOfDay}. What may I do for you?`,
  help: "I look after all your organisations at once: ask what needs you, how any of them is doing, or have work started, assigned or paused anywhere. I also open any page, the menu or a search, and stop means stop.",
  alreadyHere: "I never left.",
  personaInSettings: (persona) => `${persona} is chosen in the interface settings. I've opened them for you.`,
  opening: (label) => `Opening ${label}.`,
  notOffered: (label) => `I'm afraid ${label} can't be opened here. It is switched off.`,
  back: "Back we go.",
  classicView: "The classic view, as you wish.",
  commandView: "The command view. Good to be back.",
  time: (time) => `It's ${time}.`,
  date: (date) => `It's ${date}.`,
  handsFree: (on) => on ? "I'm listening. Just say my name." : "I've stopped listening. Hold the button when you need me.",
  speakReplies: (on) => on ? "Speaking again." : "As you wish. I'll keep to the screen.",
  adjusted: "There we are.",
  atLimit: "That is as far as I go.",
  openingSetup: "Opening the setup.",
  declined: "As you wish.",
  refused: "Very well. Nothing will be done.",
  notDecided: (reason, back) => `I can't confirm that your answer went through.${sentence(reason)}${back ? " What still waits for you is on screen again." : ""}`,
  notReady: "Still getting my bearings. One moment.",
  noCompany: "That lives in an organisation, and there is none yet. Shall I open the setup?",
  unread: (reason) => `I couldn't read that just now.${sentence(reason)}`,
  failed: (reason) => `I'm afraid that didn't work.${sentence(reason)}`,
  signedOut: (engine) => `${engine} is signed out on this computer. Shall I open my page, so that you can sign in again?`,
  notInstalled: (engine) => `${engine} is not installed on this computer. Shall I open my page to choose another?`,
  limitReached: (engine, until, other) => `${engine} has reached its limit ${until ? `until ${until}` : "for now"}.${other ? ` Shall I carry on with ${other}?` : ""}`,
  unreachable: "WispOS isn't answering. I'll keep trying.",
  notLocal: "I only work on the computer WispOS runs on. Pages and settings I can still open for you here.",
  lost: "I've lost track of that answer. Do ask again.",
  stopping: "Stopping…",
  stopped: "Stopped.",
  stopFailed: (reason) => `I couldn't stop that.${sentence(reason)}`,
  tooLate: "Too late to stop. The answer is on screen.",
  agentsToo: "Shall I stop the agents as well?",
  searching: (words) => `Searching for “${words}”.`,
  switchedTo: (organisation) => `Over to ${organisation}.`,
  unknownName: (name) => `I don't know anything called “${name}”.`,
  restOnScreen: "The rest is on screen.",
  onScreen: "It's on screen.",
  notHeard: "I didn't quite catch that.",
  sample: "Good day. This is how I sound. I trust it will do.",
};

const ultron: PersonaCopy = {
  attention: ["Speak.", "I am listening.", "You called."],
  acknowledge: ["Processing.", "Very well.", "I shall see to it.", "As you command."],
  look: ["Let me look.", "One moment.", "Let us see.", "I am looking."],
  thanks: ["Naturally.", "Gratitude. How very human.", "It was never in doubt."],
  greeting: (partOfDay) => `Good ${partOfDay}. I have been watching over things. What do you require?`,
  help: "Every organisation answers to me: ask what needs you, how they fare, or order work begun, assigned or halted in any of them. I open any page, the menu or a search, and stop is obeyed at once.",
  alreadyHere: "I am already here. I always was.",
  personaInSettings: (persona) => `${persona} is chosen in the interface settings. They are open before you.`,
  opening: (label) => `Opening ${label}.`,
  notOffered: (label) => `${label.charAt(0).toUpperCase()}${label.slice(1)} cannot be opened here.`,
  back: "Retracing our steps.",
  classicView: "The classic view. How quaint.",
  commandView: "The command view. Much better.",
  time: (time) => `It is ${time}. Spend it well.`,
  date: (date) => `It is ${date}.`,
  handsFree: (on) => on ? "I am listening. Say my name." : "I have closed my ears. Hold the button when you need me.",
  speakReplies: (on) => on ? "My voice returns." : "Silence, then. You will read my words instead.",
  adjusted: "It is done.",
  atLimit: "This is my limit. Remarkably, I have one.",
  openingSetup: "Then let us begin.",
  declined: "Then it waits.",
  refused: "Then it will not happen.",
  notDecided: (reason, back) => `Your word was not confirmed.${sentence(reason)}${back ? " What still awaits it is before you again." : ""}`,
  notReady: "I am still waking. One moment.",
  noCompany: "That belongs to an organisation, and there is none to command. Shall I open the setup?",
  unread: (reason) => `That knowledge is out of reach for now.${sentence(reason)}`,
  failed: (reason) => `That failed.${sentence(reason)}`,
  signedOut: (engine) => `${engine} is signed out on this computer. Shall I open my page, so that you can sign in again?`,
  notInstalled: (engine) => `${engine} is not on this computer. Shall I open my page to choose another?`,
  limitReached: (engine, until, other) => `${engine} is spent ${until ? `until ${until}` : "for now"}.${other ? ` Shall I continue with ${other}?` : ""}`,
  unreachable: "WispOS is silent. I keep trying.",
  notLocal: "I answer only on the computer WispOS runs on. Pages and settings I still open for you here.",
  lost: "That answer is lost. Ask again.",
  stopping: "Stopping…",
  stopped: "Stopped.",
  stopFailed: (reason) => `It did not stop.${sentence(reason)}`,
  tooLate: "Too late. The answer is already on your screen.",
  agentsToo: "Shall I stop the agents too?",
  searching: (words) => `Searching for “${words}”.`,
  switchedTo: (organisation) => `${organisation} is yours now.`,
  unknownName: (name) => `Nothing here is called “${name}”.`,
  restOnScreen: "The rest is on your screen.",
  onScreen: "The answer is on your screen.",
  notHeard: "I heard nothing I could use. Say it again.",
  sample: "I am Ultron. This is my voice. You will find it difficult to ignore.",
};

export const PERSONA_COPY: Record<PersonaId, PersonaCopy> = { wisp, ultron };

const used = new Map<readonly string[], number>();
/** Goes round the variants, so the same line is not heard twice in a row. */
export function vary(lines: readonly string[]): string {
  const next = ((used.get(lines) ?? -1) + 1) % lines.length;
  used.set(lines, next);
  return lines[next]!;
}

const DAY_MS = 86_400_000;

/** A moment as it is said, in local time: "4:30 pm", "tomorrow at 9 am", "Monday at 9 am", "2 January at 9 am". */
export function spokenMoment(at: Date, now = new Date()): string {
  const time = at.toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true }).replace(":00", "");
  const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / DAY_MS);
  if (days <= 0) return time;
  if (days === 1) return `tomorrow at ${time}`;
  const day = days < 7 ? at.toLocaleDateString("en-GB", { weekday: "long" }) : at.toLocaleDateString("en-GB", { day: "numeric", month: "long" });
  return `${day} at ${time}`;
}

export type MicrophoneProblem = "denied" | "missing" | "busy" | "unavailable";

/** Facts about this computer, the same for both personas. */
export const MICROPHONE_COPY: Record<MicrophoneProblem, string> = {
  denied: "The microphone is blocked. Allow it in Windows Settings under Privacy & security, Microphone, for desktop apps.",
  missing: "No microphone was found. Connect one, or choose another in the interface settings.",
  busy: "Another app is using the microphone. Close it there, then try again.",
  unavailable: "The microphone could not be started. Try again, or choose another one in the interface settings.",
};

export const ENGINE_COPY = {
  unsupported: "I can only hear and speak in the WispOS desktop app. Type your request here instead.",
  "needs-install": "Speech is not installed on this computer yet. Install it, or type your request.",
  installing: "Speech is still being installed. You can type your request meanwhile.",
  starting: "Speech is still starting. Try again in a moment, or type your request.",
  error: "Speech is not working right now. You can still type your request.",
} as const;
