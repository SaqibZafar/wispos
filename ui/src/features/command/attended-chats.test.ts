import { QueryClient } from "@tanstack/react-query";
import type { LiveEvent } from "@paperclipai/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { __liveUpdatesTestUtils } from "@/context/LiveUpdatesProvider";
import { setAttendedChats } from "./attended-chats";

const NOW = "2026-12-24T12:00:00.000Z";

/** Which pop-ups the news about a chat brings up on another page. */
function popUps(entityId: string) {
  const client = new QueryClient();
  const pushToast = vi.fn((_toast: { title: string }) => "toast");
  const gate = { cooldownHits: new Map<string, number[]>(), suppressUntil: 0, observedRunOutcomes: new Set<string>() };
  const deliver = (event: Omit<LiveEvent, "id" | "companyId" | "createdAt">) => __liveUpdatesTestUtils.handleLiveEvent(
    client, "company-1", "/ACM/command", { id: 1, companyId: "company-1", createdAt: NOW, toastEligible: true, ...event } as LiveEvent,
    pushToast, gate, { userId: "viewer", agentId: null },
  );
  const activity = (action: string, details: Record<string, unknown>) => deliver({ type: "activity.logged", payload: {
    entityType: "issue", entityId, action, actorType: "agent", actorId: "agent-1", actorName: "CEO", issueTitle: "Chat with CEO", details,
  } });
  activity("issue.comment_added", { commentId: "comment-1", bodySnippet: "Paris" });
  activity("issue.updated", { status: "in_review" });
  deliver({ type: "heartbeat.run.status", payload: { runId: "run-1", agentId: "agent-1", issueId: entityId, status: "failed", error: "No", finishedAt: NOW } });
  client.clear();
  return pushToast.mock.calls.map(([toast]) => toast.title);
}

afterEach(() => setAttendedChats(null));

describe("the chats the assistant looks after", () => {
  it("get no pop-ups, because the assistant shows and says the same", () => {
    expect(popUps("chat-1")).toHaveLength(3);
    setAttendedChats((id) => id === "chat-1");
    expect(popUps("chat-1")).toEqual([]);
  });

  it("do not keep back what happens elsewhere", () => {
    setAttendedChats((id) => id === "chat-1");
    expect(popUps("task-1")).toHaveLength(3);
  });
});
