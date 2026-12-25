import type { ActivityEvent } from "@paperclipai/shared";
import { hasActivityVerb } from "@/lib/activity-format";

/** Kept for the audit log, but nothing a person did or needs to know about. */
const BOOKKEEPING = new Set(["issue.read_marked", "issue.read_unmarked", "cost.reported", "cost.recorded"]);

/** Whether an event belongs in the short feed. The activity page shows all of them. */
export function belongsInFeed({ action, actorType, details }: Pick<ActivityEvent, "action" | "actorType" | "details">): boolean {
  if (BOOKKEEPING.has(action) || !hasActivityVerb(action, details)) return false;
  // Every message moves its chat between waiting and working.
  return !(action === "issue.updated" && actorType === "system" && typeof details?.conversationState === "string");
}

type FeedEvent = Pick<ActivityEvent, "action" | "actorType" | "actorId" | "entityId" | "details">;

/** The feed, newest first. Saving the same thing several times in a row is one line. */
export function feedOf<T extends FeedEvent>(events: readonly T[]): T[] {
  return events.filter(belongsInFeed).filter((event, index, all) => {
    const newer = all[index - 1];
    return !(newer && event.action.endsWith(".updated") && newer.action === event.action
      && newer.entityId === event.entityId && newer.actorId === event.actorId);
  });
}

const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : null;

/** Said when nothing names the thing any more, so a line never ends on its verb. */
const UNNAMED: Record<string, string> = {
  issue: "a task",
  agent: "an agent",
  project: "a project",
  goal: "a goal",
  routine: "a routine",
  approval: "a request",
  company: "the organization",
  heartbeat_run: "a run",
};

interface Known {
  /** The task's title, the chat's title, or the agent's name, from what is loaded. */
  title?: string | null;
}

/** What a feed line is about: the name known now, else the name the event recorded, else what kind of thing it is. */
export function feedSubject(event: Pick<ActivityEvent, "action" | "entityType" | "details">, known: Known = {}): string | null {
  const { details } = event;
  if (event.action === "approval.approved" || event.action === "approval.rejected") return known.title ?? "a request";
  // "Requested approval" is the whole sentence.
  if (event.action === "approval.created") return null;
  // Their words name the organization already: "updated organization".
  if (event.action === "company.created" || event.action === "company.updated") return text(details?.name);
  return known.title
    ?? text(details?.issueTitle) ?? text(details?.title) ?? text(details?.name) ?? text(details?.routineTitle)
    ?? UNNAMED[event.entityType] ?? null;
}
