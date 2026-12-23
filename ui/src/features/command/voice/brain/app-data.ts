import type { QueryClient } from "@tanstack/react-query";
import { attentionApi } from "@/api/attention";
import { dashboardApi } from "@/api/dashboard";
import { sortAttentionItems } from "@/lib/attention";
import { foldAttentionObligations } from "@/lib/attention-obligations";
import { coordinatorAttentionQueryKey, coordinatorCardTitle } from "@/lib/coordinator-attention";
import { queryKeys } from "@/lib/queryKeys";
import type { StatusFigures } from "../copy";

/**
 * Live events mark these entries stale as soon as something changes, so a
 * cached one can be read out at once. When the server is away the operator
 * should hear so now, not after the usual retries.
 */
const READ = { staleTime: 30_000, retry: false, networkMode: "always" } as const;

/** More titles than this nobody remembers. */
const TITLES = 3;
const TITLE_LENGTH = 110;

export async function readStatus(client: QueryClient, companyId: string): Promise<StatusFigures> {
  const { agents, tasks, costs, pendingApprovals } = await client.fetchQuery({
    queryKey: queryKeys.dashboard(companyId), queryFn: () => dashboardApi.summary(companyId), ...READ,
  });
  return {
    running: agents.running, idle: agents.active, paused: agents.paused, failing: agents.error,
    openTasks: tasks.open, blockedTasks: tasks.blocked,
    spentCents: costs.monthSpendCents, budgetCents: costs.monthBudgetCents, approvals: pendingApprovals,
  };
}

const shorten = (title: string) => title.length <= TITLE_LENGTH ? title : `${title.slice(0, title.lastIndexOf(" ", TITLE_LENGTH) + 1 || TITLE_LENGTH).trim()}…`;

/** The same cards, in the same order, as the decisions page and the command screen show. */
export async function readWaiting(client: QueryClient, companyId: string, viewerId: string | null): Promise<{ titles: string[]; total: number }> {
  const feed = await client.fetchQuery({
    queryKey: coordinatorAttentionQueryKey(companyId, viewerId, "mine"),
    queryFn: ({ signal }) => attentionApi.list(companyId, { all: true, view: "mine" }, { signal }),
    ...READ,
  });
  const cards = sortAttentionItems(foldAttentionObligations(feed.items).cards, "priority");
  return { titles: cards.slice(0, TITLES).map((card) => shorten(coordinatorCardTitle(card))), total: cards.length };
}
