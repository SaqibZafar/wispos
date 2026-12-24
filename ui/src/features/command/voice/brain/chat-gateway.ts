import type { QueryClient } from "@tanstack/react-query";
import { activityApi } from "@/api/activity";
import { agentChatsApi } from "@/api/agentChats";
import { ApiError } from "@/api/client";
import { heartbeatsApi } from "@/api/heartbeats";
import { issuesApi } from "@/api/issues";
import { queryKeys } from "@/lib/queryKeys";
import type { AskTarget, ChatGateway } from "./agent-chat";

/**
 * The agent's ordinary chat, through the same endpoints as its page: the
 * one-per-agent chat, the idempotent comment, and the runs that answer it.
 */
export const chatGateway: ChatGateway = {
  async send({ companyId, agentId }, body, requestId, onChat) {
    const chat = await agentChatsApi.ensure(companyId, agentId);
    onChat(chat.id);
    // A finished or blocked conversation picks up again with a new message, as on the chat page.
    const reopen = chat.status === "done" || chat.status === "cancelled" || chat.status === "blocked" ? true : undefined;
    return { chatId: chat.id, comment: await issuesApi.addComment(chat.id, body, reopen, undefined, [], requestId) };
  },
  liveRuns: (chatId) => heartbeatsApi.liveRunsForIssue(chatId),
  recentRuns: (chatId) => activityApi.recentRunsForIssue(chatId),
  commentsAfter: (chatId, commentId) => issuesApi.listComments(chatId, { after: commentId, order: "asc", limit: 100 }),
  hasOpenQuestion: async (chatId, since) => (await issuesApi.listInteractions(chatId))
    .some((item) => item.status === "pending" && !item.dismissedAt && new Date(item.createdAt).getTime() >= since),
  async takeBack(chatId, commentId) {
    try {
      await issuesApi.cancelComment(chatId, commentId);
      return true;
    } catch (error) {
      // 409: a run has it already. 404: it is gone. Either way it no longer waits.
      if (error instanceof ApiError && (error.status === 409 || error.status === 404)) return false;
      throw error;
    }
  },
  cancelRun: (runId) => heartbeatsApi.cancel(runId),
};

/** Shows a new message in the chat pages that are open. */
export function refreshChat(client: QueryClient, userId: string | null, { companyId, agentId }: AskTarget, chatId: string): void {
  void client.invalidateQueries({ queryKey: queryKeys.agentChats.detail(companyId, userId, agentId) });
  void client.invalidateQueries({ queryKey: queryKeys.agentChats.list(companyId, userId) });
  void client.invalidateQueries({ queryKey: queryKeys.issues.comments(chatId) });
}

/** The answer was seen or heard here, so the chat does not count as unread for it. When this fails, it simply still does. */
export async function markAnswerRead(client: QueryClient, userId: string | null, { companyId }: AskTarget, chatId: string, commentId: string): Promise<void> {
  try {
    await issuesApi.markRead(chatId, commentId);
  } catch {
    return;
  }
  await client.invalidateQueries({ queryKey: queryKeys.agentChats.list(companyId, userId) });
}
