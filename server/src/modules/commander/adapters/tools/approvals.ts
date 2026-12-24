import { cut, money, record, type Row, text } from "./directory.js";
import { shownValues } from "./shown.js";

const ENGINES: Record<string, string> = { claude_local: "Claude", codex_local: "Codex" };

export interface WaitingRequest {
  /** Names it in a question: "Approve {label} in Acme?" */
  label: string;
  /** What is granted with it, which the operator reads before they agree. */
  detail: string | null;
  /** Other words that people name it by. */
  names: string[];
}

/** What starts a program or opens a door comes first. */
const NOTABLE = /^[^:]*(command|args|cwd|url|env|skip|bypass|danger|sandbox|permission)[^:]*:/i;
const setUp = (config: unknown) => shownValues(config, 400).filter((line) => !/: (null|""|\[\]|\{\})$/.test(line))
  .sort((a, b) => Number(NOTABLE.test(b)) - Number(NOTABLE.test(a)));

const sentences = (parts: Array<string | null | undefined>) =>
  parts.filter((part): part is string => Boolean(part)).map((part) => /[.!?…]$/.test(part) ? part : `${part}.`).join(" ") || null;
const plain = (value: unknown) => text(value)?.replaceAll("_", " ") ?? null;

/** What a waiting request asks for, by its type. `by`: the agent that asks. */
export function describeRequest(approval: Row, by: string | null, manager: string | null = null): WaitingRequest {
  const payload = record(approval.payload);
  const title = text(payload.title);
  const from = by ? `${by}'s request` : "the request";
  switch (approval.type) {
    case "hire_agent": {
      const name = text(payload.name) ?? "an agent", role = title ?? plain(payload.role);
      const budget = Number(payload.budgetMonthlyCents);
      const setup = setUp(payload.adapterConfig);
      return {
        label: `${from} to hire ${name}${role ? ` as ${role}` : ""}`,
        detail: sentences([
          `Thinks with ${ENGINES[String(payload.adapterType)] ?? payload.adapterType ?? "the default program"}`,
          budget > 0 ? `Budget ${money(budget)} a month` : "No monthly budget",
          manager && `Reports to ${manager}`,
          text(payload.capabilities) && `For: ${cut(payload.capabilities, 300)}`,
          setup.length ? `Set up with ${setup.join(", ")}` : null,
        ]),
        names: [name, `hire ${name}`, ...(role ? [role] : [])],
      };
    }
    case "budget_override_required": {
      const scope = text(payload.scopeName) ?? "an agent";
      return {
        label: `the budget stop of ${scope}`,
        detail: `${scope} has used ${money(payload.observedAmount) ?? "all"} of its budget of ${money(payload.budgetAmount) ?? "this month"} and waits until the budget is higher.`,
        names: [scope, "budget"],
      };
    }
    case "approve_ceo_strategy": {
      const plan = payload.plan ?? payload.description ?? payload.strategy ?? payload.text ?? payload.summary;
      return { label: `${by ? `${by}'s` : "the"} strategy${title ? ` "${title}"` : ""}`, detail: cut(plan, 600), names: ["strategy", ...(title ? [title] : [])] };
    }
    default: {
      const subject = title ?? text(payload.name) ?? text(payload.summary) ?? text(payload.recommendedAction);
      const summary = text(payload.summary);
      return {
        label: `${from}${subject ? ` "${cut(subject, 160)}"` : ""}`,
        detail: sentences([
          summary !== subject ? cut(summary, 500) : null,
          text(payload.recommendedAction) && `It recommends: ${cut(payload.recommendedAction, 300)}`,
          text(payload.nextActionOnApproval) && `Then: ${cut(payload.nextActionOnApproval, 300)}`,
          Array.isArray(payload.risks) && payload.risks.length ? `Risks: ${cut(payload.risks.filter((risk) => text(risk)).join("; "), 400)}` : null,
        ]),
        names: subject ? [subject] : [],
      };
    }
  }
}

/** "24 Dec, 15:10", to tell two requests apart that ask for the same. */
export const askedAt = (value: unknown) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(String(value)));
