import { describe, expect, it } from "vitest";
import { belongsInFeed, feedOf, feedSubject } from "./feed";

type Event = Parameters<typeof belongsInFeed>[0];
const event = (action: string, over: Partial<Event> = {}): Event => ({ action, actorType: "system", details: null, ...over });

describe("belongsInFeed", () => {
  it.each(["issue.created", "issue.comment_added", "issue.thread_interaction_created", "agent.hire_created", "approval.created", "company.created", "company.emergency_stopped", "company.emergency_resumed", "budget.policy_upserted"])("shows %s", (action) => {
    expect(belongsInFeed(event(action))).toBe(true);
  });

  it.each(["environment.lease_acquired", "environment.lease_released", "decision_queue_item.seeded", "issue_access_grant.created", "workspace_preferences.updated"])("leaves out %s, which has no words for people", (action) => {
    expect(belongsInFeed(event(action))).toBe(false);
  });

  it.each(["issue.read_marked", "cost.reported"])("leaves out %s", (action) => {
    expect(belongsInFeed(event(action, { actorType: "user" }))).toBe(false);
  });

  it("shows a changed task status, but not a chat that waits for its next message", () => {
    expect(belongsInFeed(event("issue.updated", { details: { status: "done" } }))).toBe(true);
    expect(belongsInFeed(event("issue.updated", { details: { status: "in_review", conversationState: "waiting" } }))).toBe(false);
  });
});

describe("feedOf", () => {
  it("says once that the same thing was saved several times in a row", () => {
    const saved = (id: string, entityId: string, actorId = "user-1") => ({ id, entityId, actorId, ...event("agent.updated", { actorType: "user" }) });
    const lease = { id: "lease", entityId: "lease-1", actorId: "agent-1", ...event("environment.lease_acquired") };
    const events = [saved("5", "agent-1"), lease, saved("4", "agent-1"), saved("3", "agent-2"), saved("2", "agent-1"), saved("1", "agent-1", "user-2")];
    expect(feedOf(events).map(({ id }) => id)).toEqual(["5", "3", "2", "1"]);
  });

  it("keeps every message", () => {
    const message = (id: string) => ({ id, entityId: "chat-1", actorId: "user-1", ...event("issue.comment_added", { actorType: "user" }) });
    expect(feedOf([message("2"), message("1")])).toHaveLength(2);
  });
});

describe("feedSubject", () => {
  const created = (entityType: string, details: Record<string, unknown> | null) => ({ action: `${entityType}.created`, entityType, details });

  it.each([
    ["goal", { title: "Launch the school portal" }, "Launch the school portal"],
    ["project", { name: "Website refresh", description: "Sample" }, "Website refresh"],
    ["agent", { name: "Marketing Lead", role: "cmo" }, "Marketing Lead"],
    ["routine", { title: "Weekly status summary" }, "Weekly status summary"],
  ])("names a created %s from what the event recorded", (entityType, details, name) => {
    expect(feedSubject(created(entityType, details))).toBe(name);
  });

  it("prefers the name known now, which may have changed since", () => {
    expect(feedSubject(created("agent", { name: "Old name" }), { title: "Marketing Lead" })).toBe("Marketing Lead");
  });

  it("says what kind of thing it was when nothing names it, so no line ends on its verb", () => {
    expect(feedSubject(created("goal", null))).toBe("a goal");
    expect(feedSubject(created("project", { name: "  " }))).toBe("a project");
    expect(feedSubject({ action: "agent.paused", entityType: "agent", details: null })).toBe("an agent");
  });

  it("names an organization once", () => {
    expect(feedSubject({ action: "company.updated", entityType: "company", details: null })).toBeNull();
    expect(feedSubject({ action: "company.created", entityType: "company", details: { name: "Acme" } })).toBe("Acme");
    expect(feedSubject({ action: "company.emergency_stopped", entityType: "company", details: null })).toBe("the organization");
  });

  it("adds nothing to an approval that was asked for, as its words name it already", () => {
    expect(feedSubject({ action: "approval.created", entityType: "approval", details: { type: "request_board_approval" } })).toBeNull();
  });

  it("calls an answered approval a request unless its title is known", () => {
    expect(feedSubject({ action: "approval.approved", entityType: "approval", details: { title: "x" } })).toBe("a request");
  });
});
