import type { PersonaId } from "../../contract";
import { DESTINATIONS, type Destination } from "../../menu/destinations";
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
  /** Every plain name that opens it. */
  names: readonly string[];
  /** Its entry in the menu; none for home, which follows the interface. */
  destination?: Destination;
}

/**
 * How each page is named in "Opening ...", in British English. A page the menu
 * gains later is named after its label until it is given a line here.
 */
const SPOKEN: Record<string, string> = {
  command: "the command screen", responsibilities: "the responsibilities", chats: "your chats", tasks: "your tasks",
  decisions: "your inbox", inbox: "your task updates", approvals: "the pending approvals", "board-chat": "the conference room",
  dashboard: "the dashboard", live: "the live runs", projects: "the projects", goals: "the goals", routines: "the routines",
  artifacts: "the artifacts", records: "the databases", workspaces: "the workspaces", search: "search",
  agents: "the agents", skills: "the skills", apps: "the plugins", companies: "your organisations", "join-requests": "the join requests",
  activity: "the audit log", runs: "the runs", costs: "the costs", budgets: "the budgets", timeline: "the timeline",
  commentary: "the commentary", settings: "the settings", interface: "the interface settings", profile: "your profile",
  members: "the members", secrets: "the secrets", environments: "the environments", connections: "the AI connections",
  access: "the access settings", export: "the export", import: "the import", experimental: "the experimental settings",
  "system-plugins": "the system plugins", adapters: "the adapters",
};
const spoken = (destination: Destination) => SPOKEN[destination.id]
  ?? `the ${destination.label.toLowerCase().replace(/&/g, "and").replace(/organiz/g, "organis")}`;

/** Where a page lives while there is no organization. */
const WITHOUT_COMPANY: Record<string, string> = { interface: "/instance/settings/interface" };

/** Names people used before the menu had them, so that none of them stops working. */
const MORE_NAMES: Record<string, readonly string[]> = {
  home: ["home", "home page", "homepage", "home screen", "main screen", "main page", "start page", "dashboard", "command center", "command centre"],
  tasks: ["todos", "to do list", "todo list"],
  agents: ["agent roster", "agency", "organization", "organisation"],
  chats: ["chat"],
  decisions: ["inbox", "pending decisions", "decision queue"],
  inbox: ["notifications"],
  activity: ["activity feed"],
  costs: ["cost", "expenses"],
  interface: ["interface settings", "speech settings", "audio settings"],
  profile: ["your profile", "profile"],
  artifacts: ["artefacts"],
  companies: ["company list", "organizations"],
  apps: ["app connections"],
  connections: ["connection", "connections settings", "ai connection settings", "model connections", "provider connections"],
  "system-plugins": ["system plugin settings"],
};

/**
 * Names that more than one page answers to, and the one each opens.
 * - "dashboard", "home", "main screen", "home screen": home, the command screen in this view.
 *   The classic dashboard still opens as "classic dashboard" or "overview".
 * - "inbox": what the menu calls Inbox, the decisions that need the operator. The task inbox
 *   is "task updates", "task inbox" or "notifications".
 * - "connections": the label the menu shows for the AI connections in the settings, so that
 *   what is seen is what can be said. Apps stay "apps", "plugins", "app connections" and "integrations".
 * - "my tasks": the tasks, as "show me my tasks" always did, not the task updates.
 * - "budget", "budgets": the budgets page, no longer the costs.
 * - "organization", "org chart": the agents, as the org chart address leads there.
 */
const SETTLED: Record<string, string> = {
  dashboard: "home", home: "home", "main screen": "home", "home screen": "home",
  inbox: "decisions", "my tasks": "tasks", connections: "connections", budget: "budgets", budgets: "budgets",
  organization: "agents", organisation: "agents",
};

/** Names that are not page names, because something else answers to them first. */
export const NOT_PAGE_NAMES: Readonly<Record<string, string>> = {
  jarvis: "Said alone, the name is how the assistant is addressed; with a verb, it is a change of persona.",
  ultron: "Said alone, the name is how the assistant is addressed; with a verb, it is a change of persona.",
  "command screen": "The order to use the command view, which opens this same screen.",
};

export const SETTLED_NAMES: Readonly<Record<string, string>> = SETTLED;

function buildPages(): Record<string, Page> {
  const entries: Array<[string, Page]> = [
    ["home", { path: "/", withoutCompany: "/", label: "the main screen", names: [] }],
    ...DESTINATIONS.map((destination): [string, Page] => [destination.id, {
      path: destination.to, withoutCompany: WITHOUT_COMPANY[destination.id], label: spoken(destination), names: [], destination,
    }]),
  ];
  const pages = Object.fromEntries(entries);
  const owner = new Map<string, string>();
  const claim = (id: string, name: string) => {
    const plain = plainText(name);
    if (plain && !owner.has(plain) && !(plain in NOT_PAGE_NAMES)) owner.set(plain, SETTLED[plain] ?? id);
  };
  for (const destination of DESTINATIONS) {
    claim(destination.id, destination.label);
    for (const name of destination.names) claim(destination.id, name);
  }
  for (const [id, names] of Object.entries(MORE_NAMES)) if (pages[id]) for (const name of names) claim(id, name);
  for (const [name, id] of owner) if (pages[id]) pages[id] = { ...pages[id]!, names: [...pages[id]!.names, name] };
  return pages;
}

/** Every page the menu lists, and home. Built from the menu's list, so no page is known to one and not the other. */
export const PAGES: Readonly<Record<string, Page>> = buildPages();

export type PageId = string;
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
  | { kind: "thanks" }
  /** The full menu of the command interface, at its top or at the settings. */
  | { kind: "menu"; part: "all" | "settings" }
  | { kind: "create"; what: "task" | "agent" | "project" | "goal" | "organization" }
  | { kind: "search"; words: string }
  /** A task by its identifier, such as ACM-12. */
  | { kind: "task"; identifier: string }
  | { kind: "invite" }
  | { kind: "palette" }
  /** The menu's links out of the app. */
  | { kind: "link"; link: "docs" | "feedback" }
  /**
   * Something by name that only the app's lists can tell: an agent, a project
   * or an organization. `explicit`: the kind was said ("open project Apollo"),
   * so an unknown name is not a request for the agent.
   */
  | { kind: "named"; name: string; type: "agent" | "project" | "any" | "organization"; explicit: boolean };

/** Plain word -> page, for every name a page is known by. */
const PAGE_BY_NAME = new Map<string, PageId>(
  Object.entries(PAGES).flatMap(([id, page]) => page.names.map((name) => [name, id] as const)),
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
const DETERMINER = /^(?:all|the|my|our) /;
const PLACE = / (?:page|screen|view|tab|section|list|board|panel)$/;

/** "The my tasks" is "my tasks" before it is "tasks": some names begin with a determiner. */
function pageNamed(name: string): PageId | null {
  for (let candidate = name, steps = 0; steps < 3; steps += 1) {
    const page = PAGE_BY_NAME.get(candidate) ?? PAGE_BY_NAME.get(candidate.replace(PLACE, ""));
    if (page) return page;
    const shorter = candidate.replace(DETERMINER, "");
    if (shorter === candidate) break;
    candidate = shorter;
  }
  return null;
}

const PERSONA_VERB = /^(?:switch(?: over| back)?(?: to)?|change(?: over| back)? to|go(?: back)? to|become|be|activate|summon|load|enable|use|bring (?:in|on|back)|put on|give me|get me|i want|talk to|speak (?:to|as)|let me (?:talk|speak) to) (?:the |your )?/;
const PERSONA_NOUN = / (?:mode|persona|personality|voice|character|view)$/;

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
    `${SWITCH} [the] (classic|normal|original|old|standard|native) (view|mode|interface|layout|ui|version|look)`,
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
    "(setup|set up) [wizard]",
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

  [{ kind: "menu", part: "settings" }, sentences(
    "[open|show|show me|list|bring up] all [of] [the|my|your] settings", "[open|show|show me] [the] settings menu",
  )],
  [{ kind: "menu", part: "all" }, sentences(
    "[open|show|show me|bring up|pull up] [the|your] [main|full|command|navigation] menu",
    "(show|show me) [me] (everything|all [the] pages|all [the] places)",
  )],
  [{ kind: "link", link: "docs" }, sentences("[open|show|show me|read] [the] (documentation|docs|manual|user guide)")],
  [{ kind: "link", link: "feedback" }, sentences("(share|give|send|leave) [some] feedback", "[open] [the] feedback [page|form]", "report a (problem|bug)")],
  [{ kind: "palette" }, sentences("[open|show|bring up] [the] (command palette|palette|quick search)")],
  [{ kind: "create", what: "task" }, sentences(
    "new (task|issue|ticket|to do|todo)", "(create|add|make|start|write|open) [a] new (task|issue|ticket|to do|todo)",
    "(create|add|make|start|write) a (task|issue|ticket|to do|todo)",
  )],
  [{ kind: "create", what: "agent" }, sentences(
    "new agent", "(create|add|make|hire|open) (a|an) new agent", "(create|add|make|hire) (a|an) agent",
  )],
  [{ kind: "create", what: "project" }, sentences("new project", "(create|add|start|open) a new project", "(create|add|start) a project")],
  [{ kind: "create", what: "goal" }, sentences("new goal", "(create|add|set|open) a new goal", "(create|add|set) a goal")],
  [{ kind: "create", what: "organization" }, sentences(
    "new (company|organization|organisation)", "(set up|create|start|make|add) (a|an|my|our|the) [new|first] (company|organization|organisation)",
  )],
  [{ kind: "invite" }, sentences(
    "invite (someone|somebody|people|a person|a member|members|a colleague|colleagues|a teammate|a team member) [new]",
    "invite (someone|somebody|people|a person|a member|members|a colleague|colleagues|a teammate) to (the|this|my|our) (organization|organisation|company|team)",
    "(send|create) [an|a] (invite|invitation|invite link)", "add (a member|a team member|a person|someone to the team)",
  )],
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

/** "Search for the launch plan", and "open task ACM-12", in any spelling a recogniser gives the identifier. */
function findOrSearch(sentence: string): LocalIntent | null {
  const words = /^search (?:wispos |the app |everything |everywhere )?for (.+)$/.exec(sentence)?.[1];
  if (words) return { kind: "search", words };
  const task = /^(?:(?:open|show(?: me)?|go to|take me to|pull up|bring up) )?(?:the )?(?:task|issue|ticket) ((?:[a-z] ?){2,10}?) ?(\d+)$/.exec(sentence)
    ?? /^(?:open|show(?: me)?|go to|pull up|bring up) ([a-z]{2,10}) (\d+)$/.exec(sentence);
  if (task) return { kind: "task", identifier: `${task[1]!.replace(/ /g, "").toUpperCase()}-${task[2]}` };
  return null;
}

const SHOW = "(?:open|show(?: me)?|go to|take me to|pull up|bring up|navigate to|jump to)";
const KIND = /^(agent|project) (.+)$/;
const ORGANIZATION = new RegExp(`^(?:(?:switch|change|go|move)(?: over)? to|${SHOW}) (?:the )?(?:organi[sz]ation|company|org) (.+)$`);
/** Words that make "open ..." a sentence about something rather than a name. */
const NOT_A_NAME = /\b(?:for|that|which|who|and|then|with|about|to|from|in|on|of|by|if|when|where|why|how|what|all|every|any|some|my|our|new)\b/;

/**
 * Names that only the app's lists can tell apart: "open Friday", "open project
 * Apollo", "switch to Globex". Null for anything else. Ask only when
 * `matchIntent` found nothing: pages, personas and the views come first.
 */
export function matchNamed(text: string): Extract<LocalIntent, { kind: "named" }> | null {
  for (const sentence of readingsOf(text)) {
    const organization = ORGANIZATION.exec(sentence)?.[1];
    if (organization) return { kind: "named", name: organization, type: "organization", explicit: true };
    const switched = /^switch(?: over)? to (?:the )?(.+)$/.exec(sentence)?.[1];
    if (switched && !NOT_A_NAME.test(switched)) return { kind: "named", name: switched, type: "organization", explicit: false };
    const opened = new RegExp(`^${SHOW} (?:the )?(.+)$`).exec(sentence)?.[1];
    if (!opened) continue;
    const kind = KIND.exec(opened);
    if (kind) return { kind: "named", name: kind[2]!, type: kind[1] as "agent" | "project", explicit: true };
    if (!NOT_A_NAME.test(opened) && opened.split(" ").length <= 4) return { kind: "named", name: opened, type: "any", explicit: false };
  }
  return null;
}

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
    const found = findOrSearch(sentence);
    if (found) return found;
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
