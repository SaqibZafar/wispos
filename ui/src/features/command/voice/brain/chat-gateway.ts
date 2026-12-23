import type { QueryClient } from "@tanstack/react-query";
import { activityApi } from "@/api/activity";
import { agentChatsApi } from "@/api/agentChats";
import { heartbeatsApi } from "@/api/heartbeats";
import { issuesApi } from "@/api/issues";
import { queryKeys } from "@/lib/queryKeys";
import type { AskTarget, ChatGateway } from "./agent-chat";

/**
 * The agent's ordinary chat, through the same endpoints as its page: the
 * one-per-agent chat, the idempotent comment, and the runs that answer it.
 */
export const chatGateway: ChatGateway = {
  async send({ companyId, agentId }, body, requestId) {
    const chat = await agentChatsApi.ensure(companyId, agentId);
    // A finished or blocked conversation picks up again with a new message, as on the chat page.
    const reopen = chat.status === "done" || chat.status === "cancelled" || chat.status === "blocked" ? true : undefined;
    return { chatId: chat.id, comment: await issuesApi.addComment(chat.id, body, reopen, undefined, [], requestId) };
  },
  liveRuns: (chatId) => heartbeatsApi.liveRunsForIssue(chatId),
  recentRuns: (chatId) => activityApi.recentRunsForIssue(chatId),
  commentsAfter: (chatId, commentId) => issuesApi.listComments(chatId, { after: commentId, order: "asc", limit: 100 }),
  hasOpenQuestion: async (chatId) => (await issuesApi.listInteractions(chatId)).some((item) => item.status === "pending" && !item.dismissedAt),
};

/** Shows a new message in the chat pages that are open. */
export function refreshChat(client: QueryClient, userId: string | null, { companyId, agentId }: AskTarget, chatId: string): void {
  void client.invalidateQueries({ queryKey: queryKeys.agentChats.detail(companyId, userId, agentId) });
  void client.invalidateQueries({ queryKey: queryKeys.agentChats.list(companyId, userId) });
  void client.invalidateQueries({ queryKey: queryKeys.issues.comments(chatId) });
}
