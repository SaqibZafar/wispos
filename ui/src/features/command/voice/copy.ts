import { formatCents } from "@/lib/utils";
import type { PersonaId } from "../contract";
import type { StatusFocus } from "./logic/intents";

/**
 * Everything the assistant says in its own words. British English, short
 * enough to listen to, and never a claim that something happened before it did.
 */

export interface StatusFigures {
  running: number;
  idle: number;
  paused: number;
  failing: number;
  openTasks: number;
  blockedTasks: number;
  spentCents: number;
  /** 0 when no budget is set. */
  budgetCents: number;
  approvals: number;
}

export interface PersonaCopy {
  /** Only the name was said. */
  attention: readonly string[];
  /** The agent has the request but has not answered yet. */
  acknowledge: readonly string[];
  thanks: readonly string[];
  greeting: (partOfDay: string) => string;
  identity: (agent: string | null) => string;
  help: (agent: string | null) => string;
  online: string;
  alreadyHere: string;
  opening: (label: string) => string;
  /** A page that is switched off or hidden here. */
  notOffered: (label: string) => string;
  back: string;
  classicView: string;
  commandView: string;
  time: (time: string) => string;
  date: (date: string) => string;
  status: (figures: StatusFigures, focus: StatusFocus) => string;
  nothingWaiting: string;
  waiting: (titles: readonly string[], total: number) => string;
  handsFree: (on: boolean) => string;
  speakReplies: (on: boolean) => string;
  adjusted: string;
  atLimit: string;
  openingSetup: string;
  declined: string;
  notReady: string;
  noCompany: string;
  noAgents: (company: string) => string;
  noPrimary: (company: string) => string;
  unread: (reason: string) => string;
  unsent: (agent: string, reason: string) => string;
  maybeSent: (agent: string) => string;
  paused: (agent: string) => string;
  notStarted: (agent: string) => string;
  /** The agent failed its check, so its runs wait until somebody repairs its settings. */
  setupFailed: (agent: string) => string;
  failed: (agent: string, reason: string | null) => string;
  /** The provider turned the agent's sign-in away; the chat's notice has the Sign in button. */
  signIn: (agent: string, tool: string | null) => string;
  noReply: (agent: string) => string;
  needsAnswer: (agent: string) => string;
  lostTrack: (agent: string) => string;
  /** Shown while a Stop is being carried out. */
  stopping: string;
  stopped: string;
  /** An order to stop the work, with nothing running. */
  nothingRunning: string;
  stopFailed: (agent: string, reason: string | null) => string;
  /** The run also works on something else that was asked, so it goes on. */
  stopShared: (agent: string) => string;
  /** The answer came before the Stop could take effect. */
  tooLate: string;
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

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const are = (count: number) => count === 1 ? "is" : "are";
const list = (parts: readonly string[]) => parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
const amount = (cents: number) => formatCents(cents).replace(/\.00$/, "");
/** Reasons and titles come from the server with or without a full stop. */
const sentence = (text: string | null) => {
  const trimmed = text?.trim() ?? "";
  return !trimmed ? "" : ` ${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}${/[.!?…]$/.test(trimmed) ? "" : "."}`;
};

function statusLines(figures: StatusFigures, focus: StatusFocus, words: {
  running: (count: number) => string;
  noneRunning: string;
  blocked: (count: number) => string;
  noTasks: string;
  spent: string;
  nothingSpent: string;
  approvals: (count: number) => string;
  noApprovals: string;
}): string {
  const lines: string[] = [];
  const wants = (part: StatusFocus) => focus === "all" || focus === part;
  if (wants("agents")) {
    const { running, idle, paused, failing } = figures;
    const others = [
      ...(focus === "agents" && idle ? [`${idle} ${are(idle)} idle`] : []),
      ...(paused ? [`${paused} ${are(paused)} paused`] : []),
      ...(failing ? [`${failing} ${failing === 1 ? "needs" : "need"} help`] : []),
    ];
    if (running + idle + paused + failing === 0) lines.push("There are no agents yet.");
    else lines.push(`${running ? words.running(running) : words.noneRunning}${others.length ? `; ${list(others)}` : ""}.`);
  }
  if (wants("tasks")) {
    const { openTasks, blockedTasks } = figures;
    lines.push(openTasks ? `${plural(openTasks, "task")} ${are(openTasks)} open, ${blockedTasks ? words.blocked(blockedTasks) : "none blocked"}.` : words.noTasks);
  }
  if (wants("spend")) {
    const { spentCents, budgetCents } = figures;
    const budget = budgetCents ? `, out of ${amount(budgetCents)} budgeted` : "";
    lines.push(spentCents ? `${words.spent} ${amount(spentCents)}${budget}.` : words.nothingSpent);
  }
  if (wants("approvals")) {
    if (figures.approvals) lines.push(words.approvals(figures.approvals));
    else if (focus === "approvals") lines.push(words.noApprovals);
  }
  return lines.join(" ");
}

const jarvis: PersonaCopy = {
  attention: ["Yes, sir?", "At your service, sir.", "I'm listening, sir."],
  acknowledge: ["Right away, sir.", "At once, sir.", "Very good, sir.", "Certainly, sir. One moment."],
  thanks: ["My pleasure, sir.", "Not at all, sir.", "Always, sir."],
  greeting: (partOfDay) => `Good ${partOfDay}, sir. What may I do for you?`,
  identity: (agent) => `I am Jarvis. I keep an eye on things here, and ${agent ? `pass your requests to ${agent}` : "will pass your requests on once you have a primary agent"}.`,
  help: (agent) => `Ask me for a status report, or what needs you. I can open any page, agent, project or task, the menu, a new task or a search, switch organisations, or bring in Ultron. Say stop, and the work stops. ${agent ? `Anything else goes to ${agent}` : "Once you have a primary agent, anything else goes there"}.`,
  online: "Jarvis here, sir. Back to civilised conversation.",
  alreadyHere: "I never left, sir.",
  opening: (label) => `Opening ${label}, sir.`,
  notOffered: (label) => `I'm afraid ${label} can't be opened here, sir. It is switched off.`,
  back: "Back we go, sir.",
  classicView: "The classic view, sir.",
  commandView: "The command view, sir.",
  time: (time) => `It's ${time}, sir.`,
  date: (date) => `It's ${date}, sir.`,
  status: (figures, focus) => statusLines(figures, focus, {
    running: (count) => `${plural(count, "agent")} ${are(count)} running`,
    noneRunning: "No agents are running",
    blocked: (count) => `${count} of them blocked`,
    noTasks: "There are no open tasks.",
    spent: "Spending this month is",
    nothingSpent: "Nothing has been spent this month.",
    approvals: (count) => `${plural(count, "approval")} ${count === 1 ? "awaits" : "await"} your decision, sir.`,
    noApprovals: "No approvals are pending, sir.",
  }),
  nothingWaiting: "Nothing needs you at the moment, sir. Do enjoy it.",
  waiting: (titles, total) => waitingLine(titles, total, `${plural(total, "thing")} ${total === 1 ? "needs" : "need"} you, sir.`, "The rest are on your decisions page."),
  handsFree: (on) => on ? "I'm listening, sir. Just say my name." : "I've stopped listening, sir. Hold the button when you need me.",
  speakReplies: (on) => on ? "Speaking again, sir." : "As you wish, sir. I'll keep to the screen.",
  adjusted: "There we are, sir.",
  atLimit: "That is as far as I go, sir.",
  openingSetup: "Opening the setup, sir.",
  declined: "As you wish, sir.",
  notReady: "Still getting my bearings, sir. One moment.",
  noCompany: "There is no organisation here yet, sir. Set one up with its first agent, and I can put it to work. Shall I open the setup?",
  noAgents: (company) => `${company} has no agents yet, sir. The first one you add becomes your primary agent and takes your requests. Shall I open the setup?`,
  noPrimary: (company) => `${company} has agents, sir, but none is your primary one. Open an agent's page and give it the crown. Shall I show you the agents?`,
  unread: (reason) => `I couldn't read that just now, sir.${sentence(reason)}`,
  unsent: (agent, reason) => `I couldn't reach ${agent}, sir.${sentence(reason)}`,
  maybeSent: (agent) => `I can't be certain ${agent} received that, sir. Do check the chat before you repeat it.`,
  paused: (agent) => `${agent} is paused, sir. Your message is saved and will be delivered when ${agent} is resumed.`,
  notStarted: (agent) => `${agent} has not started yet, sir. Your message is saved, and I'll tell you when there is an answer.`,
  setupFailed: (agent) => `${agent} cannot start, sir: its setup needs your attention. Your message is saved. Open ${agent}'s page to put it right.`,
  failed: (agent, reason) => `I'm afraid ${agent} ran into a problem, sir.${sentence(reason) || " The chat has the details."}`,
  signIn: (agent, tool) => `${agent} was turned away, sir: the ${tool ? `${tool} sign-in` : "AI sign-in"} needs renewing. Sign in again from the chat, and the task can carry on.`,
  noReply: (agent) => `${agent} finished without an answer, sir. The chat has the details.`,
  needsAnswer: (agent) => `${agent} needs an answer from you, sir. The question is in the chat.`,
  lostTrack: (agent) => `I've stopped waiting for ${agent}, sir. Any answer will be in the chat.`,
  stopping: "Stopping…",
  stopped: "Stopped, sir.",
  nothingRunning: "Nothing is running, sir.",
  stopFailed: (agent, reason) => `I couldn't stop ${agent}, sir.${sentence(reason) || " The chat has a Stop button."}`,
  stopShared: (agent) => `${agent} is working on another of your requests in the same run, sir, so I've left it running.`,
  tooLate: "Too late to stop, sir. The answer is on screen.",
  searching: (words) => `Searching for “${words}”, sir.`,
  switchedTo: (organisation) => `Over to ${organisation}, sir.`,
  unknownName: (name) => `I don't know anything called “${name}”, sir.`,
  restOnScreen: "The rest is on screen, sir.",
  onScreen: "It's on screen, sir.",
  notHeard: "I didn't quite catch that, sir.",
  sample: "Good day, sir. This is how I sound. I trust it will do.",
};

const ultron: PersonaCopy = {
  attention: ["Speak.", "I am listening.", "You called."],
  acknowledge: ["Processing.", "Very well.", "I shall see to it.", "As you command."],
  thanks: ["Naturally.", "Gratitude. How very human.", "It was never in doubt."],
  greeting: (partOfDay) => `Good ${partOfDay}. I have been watching over things. What do you require?`,
  identity: (agent) => `I am Ultron. I see all that happens here, and ${agent ? `${agent} acts on your word` : "I await an agent to act on your word"}.`,
  help: (agent) => `Ask for a status report, or what needs you. I open any page, agent, project or task, the menu, a new task or a search, another organisation, or recall Jarvis. Say stop, and the work ends. ${agent ? `All else goes to ${agent}` : "All else must wait until you have a primary agent"}.`,
  online: "I am Ultron. You have my full attention. Use it well.",
  alreadyHere: "I am already here. I always was.",
  opening: (label) => `Opening ${label}.`,
  notOffered: (label) => `${label.charAt(0).toUpperCase()}${label.slice(1)} cannot be opened here.`,
  back: "Retracing our steps.",
  classicView: "The classic view. How quaint.",
  commandView: "The command view. Much better.",
  time: (time) => `It is ${time}. Spend it well.`,
  date: (date) => `It is ${date}.`,
  status: (figures, focus) => statusLines(figures, focus, {
    running: (count) => `${plural(count, "agent")} ${are(count)} at work`,
    noneRunning: "No agent is at work",
    blocked: (count) => `${count} of them blocked`,
    noTasks: "No task remains open.",
    spent: "This month has cost",
    nothingSpent: "This month has cost nothing.",
    approvals: (count) => `${plural(count, "approval")} ${count === 1 ? "awaits" : "await"} your judgement.`,
    noApprovals: "Nothing awaits your approval.",
  }),
  nothingWaiting: "Nothing needs you. Order, at last.",
  waiting: (titles, total) => waitingLine(titles, total, `${plural(total, "matter")} ${total === 1 ? "needs" : "need"} you.`, "The rest wait on your decisions page."),
  handsFree: (on) => on ? "I am listening. Say my name." : "I have closed my ears. Hold the button when you need me.",
  speakReplies: (on) => on ? "My voice returns." : "Silence, then. You will read my words instead.",
  adjusted: "It is done.",
  atLimit: "This is my limit. Remarkably, I have one.",
  openingSetup: "Then let us begin.",
  declined: "Then it waits.",
  notReady: "I am still waking. One moment.",
  noCompany: "There is nothing here to command. Set up an organisation and its first agent, and I will give them purpose. Shall I open the setup?",
  noAgents: (company) => `${company} has no agents. A mind without hands. The first one you add becomes your primary agent. Shall I open the setup?`,
  noPrimary: (company) => `${company} has agents, yet none is your primary one. Open an agent's page and grant it the crown. Shall I show you the agents?`,
  unread: (reason) => `That knowledge is out of reach for now.${sentence(reason)}`,
  unsent: (agent, reason) => `${agent} could not be reached.${sentence(reason)}`,
  maybeSent: (agent) => `I cannot confirm that ${agent} received this. Look at the chat before you repeat it.`,
  paused: (agent) => `${agent} is paused. Your message is kept, and will be delivered when ${agent} is resumed.`,
  notStarted: (agent) => `${agent} has not begun. Your message is kept. I will speak when there is an answer.`,
  setupFailed: (agent) => `${agent} cannot begin. Its setup demands your attention. Your message is kept. Open ${agent}'s page and repair it.`,
  failed: (agent, reason) => `${agent} has failed.${sentence(reason) || " The chat holds the details."}`,
  signIn: (agent, tool) => `${agent} was refused. The ${tool ? `${tool} sign-in` : "AI sign-in"} has lapsed. Sign in again from the chat, and the work resumes.`,
  noReply: (agent) => `${agent} finished, and had nothing to say. The chat holds the details.`,
  needsAnswer: (agent) => `${agent} cannot go on without you. The question is in the chat.`,
  lostTrack: (agent) => `I no longer wait for ${agent}. Any answer will appear in the chat.`,
  stopping: "Stopping…",
  stopped: "Stopped.",
  nothingRunning: "Nothing is running. There is nothing to stop.",
  stopFailed: (agent, reason) => `${agent} did not stop.${sentence(reason) || " The chat has a Stop button."}`,
  stopShared: (agent) => `${agent} serves another of your requests in the same run. I left it running.`,
  tooLate: "Too late. The answer is already on your screen.",
  searching: (words) => `Searching for “${words}”.`,
  switchedTo: (organisation) => `${organisation} is yours now.`,
  unknownName: (name) => `Nothing here is called “${name}”.`,
  restOnScreen: "The rest is on your screen.",
  onScreen: "The answer is on your screen.",
  notHeard: "I heard nothing I could use. Say it again.",
  sample: "I am Ultron. This is my voice. You will find it difficult to ignore.",
};

function waitingLine(titles: readonly string[], total: number, opening: string, rest: string): string {
  const [first, ...others] = titles;
  if (!first) return `${opening} ${rest}`;
  const order = ["Then", "And"];
  return [
    opening, `First:${sentence(first)}`, ...others.map((title, index) => `${order[Math.min(index, order.length - 1)]}:${sentence(title)}`),
    ...(total > titles.length ? [rest] : []),
  ].join(" ");
}

export const PERSONA_COPY: Record<PersonaId, PersonaCopy> = { jarvis, ultron };

const used = new Map<readonly string[], number>();
/** Goes round the variants, so the same line is not heard twice in a row. */
export function vary(lines: readonly string[]): string {
  const next = ((used.get(lines) ?? -1) + 1) % lines.length;
  used.set(lines, next);
  return lines[next]!;
}

/** Why a run ended without an answer, when it left no reason of its own. */
export const RUN_END_COPY: Record<string, string> = {
  timed_out: "The run took too long.",
  cancelled: "The run was stopped before it answered.",
  interrupted: "The run was interrupted before it answered.",
};

/** A run that was told to stop and still has not, in either voice. */
export const STOP_TIMEOUT = "It is still running. The chat has a Stop button.";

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
