import { useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import type { AttentionItem } from "@paperclipai/shared";
import { activityApi } from "@/api/activity";
import { dashboardApi } from "@/api/dashboard";
import { issuesApi } from "@/api/issues";
import { useAgentChatNavigation } from "@/hooks/useAgentChatNavigation";
import { useAttentionViewFeed } from "@/hooks/useAttentionViews";
import { useCompanyLiveRunsQuery } from "@/hooks/useCompanyLiveRunsQuery";
import { isWaitingToStart } from "@/lib/agent-queue-wait";
import { attentionStatus, isInlineResolvable, sortAttentionItems } from "@/lib/attention";
import { foldAttentionObligations } from "@/lib/attention-obligations";
import { companyAgentsQuery } from "@/lib/company-agents-query";
import { buildCompanyUserProfileMap } from "@/lib/company-members";
import { companyUserDirectoryQueryOptions } from "@/lib/companyUserDirectoryQuery";
import { queryKeys } from "@/lib/queryKeys";
import { toCoreAgents } from "./core-state";

/**
 * The reads behind the command screen. Keys and shapes are the ones the
 * dashboard and sidebar use, so the caches are shared and live events refresh
 * them. Nothing here is fetched that those pages could not show.
 */
const LIVE_STALE_MS = 30_000;
/** More than the panel shows, because it leaves out what only the audit log needs. */
const ACTIVITY_LIMIT = 60;

export const useSummary = (companyId: string) => useQuery({
  queryKey: queryKeys.dashboard(companyId),
  queryFn: () => dashboardApi.summary(companyId),
  staleTime: LIVE_STALE_MS,
  refetchOnWindowFocus: false,
});

export const useTaskIndex = (companyId: string) => useQuery({
  queryKey: queryKeys.issues.listIndex(companyId),
  queryFn: ({ signal }) => issuesApi.listCompact(companyId, { projection: "index" }, { signal }),
});

export const useActivity = (companyId: string) => useQuery({
  queryKey: [...queryKeys.activity(companyId), { limit: ACTIVITY_LIMIT }],
  queryFn: () => activityApi.list(companyId, { limit: ACTIVITY_LIMIT }),
  staleTime: LIVE_STALE_MS,
  refetchOnWindowFocus: false,
});

/** The operator's chats by id. The task index does not have them. */
export function useChats() {
  const { chats } = useAgentChatNavigation();
  return useMemo(() => new Map(chats.data?.map((chat) => [chat.id, chat])), [chats.data]);
}

export function useUserProfiles(companyId: string) {
  const { data } = useQuery(companyUserDirectoryQueryOptions(companyId));
  return useMemo(() => buildCompanyUserProfileMap(data?.users), [data?.users]);
}

/** What waits for you, most urgent first, one card for each decision. */
export function useRequests(companyId: string | null) {
  const query = useAttentionViewFeed(companyId, "mine");
  const items = query.data?.items;
  const requests = useMemo(() => items ? sortAttentionItems(foldAttentionObligations(items).cards, "priority") : null, [items]);
  return { query, requests };
}

export const blockingIds = (requests: readonly AttentionItem[]) =>
  requests.filter((item) => attentionStatus(item) === "blocked").map((item) => item.id);

/** Approvals that need no form or reading: the same yes or no as in the inbox. */
export const isPlainApproval = (item: AttentionItem) => item.sourceKind === "approval" && isInlineResolvable(item);

/** The hired agents with a live status, and the run each working agent is on. */
export function useCrew(companyId: string | null) {
  const query = useQuery({ ...companyAgentsQuery(companyId ?? ""), enabled: companyId !== null });
  const { data: runs } = useCompanyLiveRunsQuery(companyId);
  const agents = query.data;
  // Run events arrive several times a second; the core only cares when an agent changes.
  const last = useRef<ReturnType<typeof toCoreAgents> | null>(null);
  const crew = useMemo(() => {
    const next = agents ? toCoreAgents(agents, runs ?? []) : null;
    const same = next && last.current?.length === next.length && next.every((agent, i) => {
      const before = last.current![i]!;
      return agent.id === before.id && agent.name === before.name && agent.status === before.status;
    });
    if (!same) last.current = next;
    return last.current;
  }, [agents, runs]);
  const { runOf, queued } = useMemo(() => ({
    runOf: new Map((runs ?? []).filter((run) => !isWaitingToStart(run)).map((run) => [run.agentId, run])),
    queued: new Set((runs ?? []).filter(isWaitingToStart).map((run) => run.agentId)),
  }), [runs]);
  return { query, crew, runOf, queued };
}
