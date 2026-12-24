import { COMMANDER_PERSONA_NAMES, type CommanderConfirmation, type CommanderExchange, type CommanderPersona } from "@paperclipai/shared";
import { NOT_FOR_ME } from "./overheard.js";

/** The system prompt: each file under its own name, so that the model can tell the soul from the instructions. */
export function systemPrompt(files: Array<{ path: string; content: string }>): string {
  return files.map((file) => `# ${file.path}\n\n${file.content.trim()}\n`).join("\n\n");
}

/** "Thursday 24 December 2026, 15:10, Pakistan Standard Time" */
export function spokenTime(now: Date, timeZone?: string): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    timeZoneName: "long", timeZone,
  }).formatToParts(now).map((part) => [part.type, part.value]));
  return `${parts.weekday} ${parts.day} ${parts.month} ${parts.year}, ${parts.hour}:${parts.minute}, ${parts.timeZoneName}`;
}

/** What an action the operator agreed to came to. */
export interface ActionResult {
  action: string;
  outcome: "done" | "failed" | "skipped";
  /** Why it failed. */
  message: string | null;
}

/** "Delete the project Website in Acme?" becomes "Delete the project Website in Acme". */
export const actionStatement = (action: string) => action.trim().replace(/\?+$/, "");

/** How a confirmation that the model does not know about yet ended. */
export function confirmationOutcome(confirmation: CommanderConfirmation): string | null {
  const action = actionStatement(confirmation.action);
  if (confirmation.decision === "refused") return `The operator did not agree to: ${action}. It was not carried out.`;
  if (confirmation.decision === "lapsed") return `${action}: dropped, because the operator went on without answering. It was not carried out.`;
  return null;
}

function resultLine(result: ActionResult): string {
  const action = actionStatement(result.action);
  if (result.outcome === "done") return `Done: ${action}.`;
  if (result.outcome === "failed") return `Failed: ${action}. ${result.message ?? "It did not work."}`;
  return `Not carried out after that failure: ${action}.`;
}

/** The answer the server gives itself when the model cannot report: the actions have happened by then. */
export function serverReport(results: ActionResult[]): string {
  return results.map(resultLine).join(" ");
}

const HISTORY_ANSWER_MAX = 1_200;

function historyLines(exchanges: CommanderExchange[]): string {
  return exchanges.map((exchange) => {
    const answer = exchange.answer.length > HISTORY_ANSWER_MAX ? `${exchange.answer.slice(0, HISTORY_ANSWER_MAX)}…` : exchange.answer;
    const asked = exchange.question === null ? "(The operator decided on an action.)" : `Operator: ${exchange.question}`;
    return `${asked}\n${COMMANDER_PERSONA_NAMES[exchange.persona]}: ${answer || `(no answer: ${exchange.status})`}`;
  }).join("\n\n");
}

/** Without this a model introduces itself with the name that it reads in the answers before its own. */
function takingOver(exchanges: CommanderExchange[], persona: CommanderPersona): string {
  const other = exchanges.find((exchange) => exchange.persona !== persona);
  return other ? `. The answers of ${COMMANDER_PERSONA_NAMES[other.persona]} are not yours: you are ${COMMANDER_PERSONA_NAMES[persona]}.` : "";
}

export interface MessageFrame {
  /** Who answers. */
  persona: CommanderPersona;
  now: Date;
  timeZone?: string;
  /** Only in the first message of a session: what was said before it. */
  history: CommanderExchange[];
  /** "Acme, page /ACM/issues", or null when nothing is known. */
  onScreen: string | null;
  /** Only when it differs from what this session heard last. */
  situation: string | null;
  outcomes: string[];
  /** The operator's words, or null for the report after a decision. */
  words: string | null;
  /** The words were heard without the name, and may have been meant for somebody else. */
  doubtful?: boolean;
  /** Such words begin with a yes to what it asked, so it may act on them. */
  agreed?: boolean;
  /** For the report after a decision: what was carried out. */
  carriedOut: ActionResult[];
}

const DOUBT = `The microphone stays open for a moment after you have spoken. It heard the words below without your name, so they may be the operator going on with you, or people or a television in the room. They are for you if they make sense as a request, a question or a reply to you. If they do not, answer with exactly ${NOT_FOR_ME} and nothing else, and use no tool: then nobody hears an answer. Do not ask what was meant.`;
const ONLY_LOOK = "On words like these you may look things up and stop work, but not change anything. If they ask for a change, say in one short question what you would do, and do it once the operator says yes. Vague words such as \"come on\" are no yes.";

/** One message to the model. Small and in the same order every time, with the operator's words last and marked as theirs. */
export function messageFrame(frame: MessageFrame): string {
  const blocks: string[] = [];
  if (frame.history.length) {
    blocks.push(`[What was said before, earlier in this conversation]\n${historyLines(frame.history)}\n[End of what was said before${takingOver(frame.history, frame.persona)}]`);
  }
  const header = [`[${spokenTime(frame.now, frame.timeZone)}]`];
  if (frame.onScreen) header.push(`[On screen: ${frame.onScreen}]`);
  if (frame.situation) header.push(`[Situation of all organizations]\n${frame.situation.trim()}`);
  for (const outcome of frame.outcomes) header.push(`[${outcome}]`);
  blocks.push(header.join("\n"));
  if (frame.words !== null) {
    blocks.push(frame.doubtful ? `[${DOUBT}${frame.agreed ? "" : ` ${ONLY_LOOK}`}]\n\nHeard:\n${frame.words}` : `The operator says:\n${frame.words}`);
  }
  else blocks.push(`[The operator agreed, and WispOS carried it out]\n${frame.carriedOut.map(resultLine).join("\n")}\n\nReport how it went in a sentence or two.`);
  return blocks.join("\n\n");
}
