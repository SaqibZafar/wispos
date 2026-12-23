import type { PersonaId } from "../../contract";
import type { InterfaceMode } from "../../preferences";
import { personaCalled } from "./wake-word";
import { plainText, readingsOf, withoutPoliteEnd } from "./words";

export interface Page {
  /** Company-relative; the router adds the prefix. "/" follows whatever home currently is. */
  path: string;
  /** Where the page is while there is no company, if it exists then. */
  withoutCompany?: string;
  /** Completes "Opening ...". */
  label: string;
  names: readonly string[];
}

export const PAGES = {
  home: {
    path: "/", withoutCompany: "/", label: "the main screen",
    names: ["home", "home page", "homepage", "home screen", "main screen", "main page", "start page", "dashboard", "command center", "command centre"],
  },
  tasks: { path: "/issues", label: "your tasks", names: ["tasks", "task list", "issues", "to dos", "todos", "to do list", "todo list"] },
  // "Agency" is what the engine's recogniser makes of a quick "agents".
  agents: { path: "/agents/all", label: "the agents", names: ["agents", "agent list", "agent roster", "team", "agency"] },
  chats: { path: "/chats", label: "your chats", names: ["chats", "chat", "conversations", "messages"] },
  approvals: { path: "/approvals/pending", label: "the pending approvals", names: ["approvals", "pending approvals", "approval queue"] },
  decisions: { path: "/decisions", label: "your decisions", names: ["decisions", "pending decisions", "decision queue"] },
  inbox: { path: "/inbox", label: "your inbox", names: ["inbox", "notifications"] },
  projects: { path: "/projects", label: "the projects", names: ["projects", "project list"] },
  goals: { path: "/goals", label: "the goals", names: ["goals", "objectives"] },
  routines: { path: "/routines", label: "the routines", names: ["routines", "schedules", "scheduled tasks", "automations"] },
  skills: { path: "/skills", label: "the skills", names: ["skills", "skill library"] },
  apps: { path: "/apps", label: "the apps", names: ["apps", "connections", "integrations", "connectors"] },
  activity: { path: "/activity", label: "the activity log", names: ["activity", "activity log", "activity feed", "audit log"] },
  costs: { path: "/costs", label: "the costs", names: ["costs", "cost", "spend", "spending", "budget", "budgets", "expenses"] },
  settings: { path: "/company/settings", label: "the settings", names: ["settings", "company settings", "organization settings", "organisation settings"] },
  interface: {
    path: "/company/settings/interface", withoutCompany: "/instance/settings/interface", label: "the interface settings",
    names: ["interface", "interface settings", "voice settings", "speech settings", "microphone settings", "audio settings", "sound settings"],
  },
  members: { path: "/company/settings/members", label: "the members", names: ["members", "people", "users", "team members"] },
  artifacts: { path: "/artifacts", label: "the artifacts", names: ["artifacts", "artefacts", "files", "documents", "deliverables"] },
  org: { path: "/org", label: "the organisation chart", names: ["org chart", "organization chart", "organisation chart", "organization", "organisation", "org"] },
  timeline: { path: "/timeline", label: "the timeline", names: ["timeline"] },
  search: { path: "/search", label: "search", names: ["search"] },
  companies: { path: "/companies", label: "your organisations", names: ["companies", "organizations", "organisations", "company list"] },
} satisfies Record<string, Page>;

export type PageId = keyof typeof PAGES;
export type StatusFocus = "all" | "agents" | "tasks" | "spend" | "approvals";

export type LocalIntent =
  | { kind: "status"; focus: StatusFocus }
  | { kind: "attention" }
  | { kind: "open"; page: PageId }
  | { kind: "back" }
  /** `null`: the other one. */
  | { kind: "persona"; persona: PersonaId | null }
  | { kind: "interface"; mode: InterfaceMode }
  | { kind: "time" }
  | { kind: "date" }
  | { kind: "setup" }
  | { kind: "hands-free"; on: boolean }
  | { kind: "speak-replies"; on: boolean }
  | { kind: "volume"; direction: "up" | "down" }
  | { kind: "pace"; direction: "up" | "down" }
  | { kind: "help" }
  | { kind: "identity" }
  | { kind: "greeting" }
  | { kind: "thanks" };

/** Plain word -> page, for every name a page is known by. */
const PAGE_BY_NAME = new Map<string, PageId>(
  (Object.keys(PAGES) as PageId[]).flatMap((id) => PAGES[id].names.map((name) => [name, id] as const)),
);

/** Whole sentences: "[the] (big|small) dog" makes "the" optional and one of the two sizes required. */
function sentences(...patterns: readonly string[]): RegExp {
  const sources = patterns.map((pattern) => pattern
    .split(/ (?![^[(]*[\])])/)
    .map((part) => part.startsWith("[") ? `(?: (?:${part.slice(1, -1)}))?` : ` (?:${part.replace(/^\(|\)$/g, "")})`)
    .join(""));
  return new RegExp(`^(?:${sources.join("|")})$`);
}
const says = (pattern: RegExp, sentence: string) => pattern.test(` ${sentence}`);

const OPEN = /^(?:open(?: up)?|show(?: me)?|display|go(?: back)? to|goto|take me(?: back)? to|bring me to|bring up|pull up|navigate to|switch to|jump to|head to|view|see|let me see|get me to) /;
const DETERMINER = /^(?:(?:all|the|my|our) ){1,2}/;
const PLACE = / (?:page|screen|view|tab|section|list|board|panel)$/;

function pageNamed(name: string): PageId | null {
  const bare = name.replace(DETERMINER, "");
  return PAGE_BY_NAME.get(bare) ?? PAGE_BY_NAME.get(bare.replace(PLACE, "")) ?? null;
}

const PERSONA_VERB = /^(?:switch(?: over| back)?(?: to)?|change(?: over| back)? to|go(?: back)? to|become|be|activate|summon|load|enable|use|bring (?:in|on|back)|put on|give me|get me|i want|talk to|speak (?:to|as)|let me (?:talk|speak) to) (?:the |your )?/;
const PERSONA_NOUN = / (?:mode|persona|personality|voice|character)$/;

function personaNamed(sentence: string): PersonaId | null {
  const name = sentence.replace(PERSONA_VERB, "").replace(PERSONA_NOUN, "");
  // The name alone is how the assistant is addressed, not an order to change.
  return name === sentence ? null : personaCalled(name);
}

const SWITCH = "[switch to|switch back to|go to|go back to|change to|change back to|return to|open|show|show me|use|enable|turn on|take me back to]";

const RULES: ReadonlyArray<readonly [LocalIntent, RegExp]> = [
  [{ kind: "status", focus: "all" }, sentences(
    "[give me|get me|read me|show me] [a|the|my|our|your] [quick|full|complete|current|latest|short|brief|company] (status|status rep\\w+|status update|sitrep|situation report|report|briefing) [on the company|of the company|on the business|of the business]",
    "(whats|what is) (the|our|my) [current] (status|situation)",
    "how are (we|things) [doing|going|looking]",
    "(hows|how is) (everything|the company|the business) [doing|going|looking]",
    "(whats|what is) (going on|happening)",
    "where do we stand", "brief me", "update me",
  )],
  [{ kind: "status", focus: "agents" }, sentences(
    "(how many|which|what) agents (are|do we have) [currently] [running|working|active|busy]",
    "(is|are) (anyone|anybody|any agents) (running|working|active)",
    "(whos|who is) (running|working|active)",
  )],
  [{ kind: "status", focus: "tasks" }, sentences(
    "how many [open|blocked] tasks (are|do we have|are there) [currently] [open|blocked|left|in progress]",
    "how many (open|blocked) tasks",
  )],
  [{ kind: "status", focus: "spend" }, sentences(
    "how much (have we spent|did we spend|are we spending|has been spent) [so far] [this month]",
    "(whats|what is) (the|our) [current] (spend|spending|budget|cost) [this month|for the month|for this month]",
  )],
  [{ kind: "status", focus: "approvals" }, sentences(
    "[are there] any [pending] approvals [pending|waiting]",
    "how many [pending] approvals [are|are there] [pending|waiting]",
  )],

  [{ kind: "attention" }, sentences(
    "(what|does anything|does something|is there anything that|anything that|anything) (need|needs|require|requires) [my] (me|attention|input|approval|decision|review) [today]",
    "what do i (need|have) to (decide|approve|look at|review|answer)",
    "what should i look at [first|next]",
    "(whats|what is|is anything|anything) waiting (on|for) me",
    "[is there] anything for me",
    "(whats|what is) on my (desk|plate)",
  )],

  [{ kind: "open", page: "home" }, sentences(
    "(go|take me|bring me|get me|return|back|go back|take me back) home",
    "return to [the] (home|main|command) (page|screen|centre|center)",
  )],
  [{ kind: "back" }, sentences("[go|take me] back [one page|a page]", "[go to] [the] previous page")],

  [{ kind: "interface", mode: "classic" }, sentences(
    `${SWITCH} [the] (classic|normal|original|old|standard) (view|mode|interface|layout|ui|version|look)`,
    "(switch|go|change) [back] to [the] (classic|original)",
    "(exit|leave|close|turn off) [the] command (view|mode|interface|screen)",
  )],
  [{ kind: "interface", mode: "command" }, sentences(
    `${SWITCH} [the] command (view|mode|interface|screen)`,
    "(exit|leave|close|turn off) [the] classic (view|mode|interface)",
  )],
  [{ kind: "persona", persona: null }, sentences(
    "(switch|change|swap|toggle) [the|your] (persona|personality|voice|character|assistant)",
  )],

  [{ kind: "time" }, sentences(
    "[whats|what is|tell me|give me] the [current] time", "what time is it", "do you (have|know) the time", "[current] time",
  )],
  [{ kind: "date" }, sentences(
    "[whats|what is|tell me|give me] (the|todays) [current] date [today]", "(what|which) day is (it|today) [today]",
    "(whats|what is) (today|the day) [today]", "date",
  )],

  [{ kind: "setup" }, sentences(
    "(open|start|begin|run|launch|show|resume|continue) [the] (onboarding|setup|set up) [wizard]", "onboarding", "get started",
    "(set up|create|start|make|add) (a|an|my|our|the) [new|first] (company|organization|organisation)",
    "(hire|create|add|make|set up) (my|our|the) first agent",
  )],

  [{ kind: "hands-free", on: false }, sentences(
    "stop listening", "go to sleep", "mute [the|my] (microphone|mic)",
    "(turn|switch) off [the] (hands free|handsfree|microphone|mic|listening) [mode]",
    "[turn|switch] [the] (hands free|handsfree|microphone|mic|listening) [mode] off",
  )],
  [{ kind: "hands-free", on: true }, sentences(
    "(start|keep) listening", "(go|be) (hands free|handsfree)", "listen for (me|your name)",
    "(turn|switch) on [the] (hands free|handsfree|listening) [mode]",
    "[turn|switch] [the] (hands free|handsfree|listening) [mode] on", "(hands free|handsfree) [mode]",
  )],
  [{ kind: "speak-replies", on: false }, sentences(
    "mute [yourself]", "text only", "(turn|switch) off [the|your] voice", "[turn|switch] [the|your] voice off",
    "stop (reading|speaking|saying) (replies|answers) [aloud|out loud]",
  )],
  [{ kind: "speak-replies", on: true }, sentences(
    "unmute [yourself]", "speak (again|to me)", "(turn|switch) on [the|your] voice", "[turn|switch] [the|your] voice [back] on",
    "(read|speak|say) (replies|answers) (aloud|out loud)",
  )],
  [{ kind: "volume", direction: "up" }, sentences(
    "[speak|talk|be] [a bit|a little] louder", "speak up", "turn it up", "[turn|put] [the|your] volume up",
    "(turn up|increase|raise) [the|your] volume",
  )],
  [{ kind: "volume", direction: "down" }, sentences(
    "[speak|talk|be] [a bit|a little] (quieter|softer)", "(speak|talk) more quietly", "turn it down", "[turn|put] [the|your] volume down",
    "(turn down|decrease|lower|reduce) [the|your] volume", "not so loud",
  )],
  [{ kind: "pace", direction: "up" }, sentences("(speak|talk) [a bit|a little] (faster|quicker|more quickly)")],
  [{ kind: "pace", direction: "down" }, sentences("(speak|talk) [a bit|a little] (slower|more slowly)", "slow down")],

  [{ kind: "help" }, sentences(
    "help [me]", "what can (you do|i say|i ask|i ask you)", "what commands (are there|do you know|do you have)",
    "(list|show|show me) [the|your] commands",
  )],
  [{ kind: "identity" }, sentences(
    "(who|what) are you", "(whats|what is) your name", "introduce yourself", "who am i (talking|speaking) to",
  )],
  [{ kind: "greeting" }, sentences(
    "(hello|hi|hey|greetings|good morning|good afternoon|good evening|good day) [there]", "[are] you (there|awake|online|with me|ready)",
    "can you hear me", "do you (hear|read) me", "how are you [doing] [today]", "wake up",
  )],
  [{ kind: "thanks" }, sentences(
    "(thanks|thank you|many thanks|cheers) [a lot|so much|very much]", "well done", "(good|nice) (job|work)", "much appreciated",
  )],
];

/** What "open tasks" and "switch to" become when they are said quickly. */
const RUN_TOGETHER = /^(open|show|switch|turn)ed /;

/**
 * Finds a command this computer can answer by itself, or null for anything
 * that belongs to the agent. Only a whole sentence matches: "open tasks" is a
 * page, "open tasks for the launch" is a request.
 *
 * `answering`: the agent just asked something, so a bare noun such as
 * "settings" is an answer to it and not a command.
 */
export function matchIntent(text: string, options: { answering?: boolean } = {}): LocalIntent | null {
  const { answering = false } = options;
  for (const reading of readingsOf(text)) {
    const sentence = reading.replace(RUN_TOGETHER, "$1 ");
    if (!sentence || (answering && !sentence.includes(" "))) continue;
    const persona = personaNamed(sentence);
    if (persona) return { kind: "persona", persona };
    const rule = RULES.find(([, pattern]) => says(pattern, sentence));
    if (rule) return rule[0];
    const opened = sentence.replace(OPEN, "");
    const page = answering && opened === sentence ? null : pageNamed(opened);
    if (page) return { kind: "open", page };
  }
  return null;
}

const YES = sentences(
  "(yes|yeah|yep|yup|sure|ok|okay|of course|certainly|absolutely|affirmative|proceed|by all means) [do|do it|open it|go ahead|of course]",
  "do (it|so|that)", "please do", "go (ahead|on)", "open it",
);
const NO = sentences("(no|nope|negative) [not now|not yet|dont]", "not (now|yet)", "[maybe] later", "dont", "leave it");

/** An answer to a question the assistant itself just asked: yes, no, or null for something else. */
export function matchConsent(text: string): boolean | null {
  // "Okay" is politeness before a request, but here it is the answer.
  const readings = [...readingsOf(text), withoutPoliteEnd(plainText(text))];
  if (readings.some((sentence) => says(NO, sentence))) return false;
  return readings.some((sentence) => says(YES, sentence)) ? true : null;
}
