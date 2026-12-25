import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { PluginRecord } from "@paperclipai/shared";
import { accountSessionQueryOptions, experimentalSettingsQueryOptions } from "@/api/companies-query";
import { healthApi } from "@/api/health";
import { companySettingsPluginsQueryOptions } from "@/components/company-settings-sidebar-queries";
import { useCompany } from "@/context/CompanyContext";
import { useTheme } from "@/context/ThemeContext";
import { useAgentChatNavigation } from "@/hooks/useAgentChatNavigation";
import { useCloudInstance } from "@/hooks/useCloudInstance";
import { useCompanyLiveRunsQuery } from "@/hooks/useCompanyLiveRunsQuery";
import { useCompanyOrder } from "@/hooks/useCompanyOrder";
import { useCoordinatorAttentionCount } from "@/hooks/useCoordinatorAttentionCount";
import { useHiddenSettings } from "@/hooks/useHiddenSettings";
import { useInboxBadge } from "@/hooks/useInboxBadge";
import { usePinnedNavigation } from "@/hooks/usePinnedNavigation";
import { useRecentTasks } from "@/hooks/useRecentTasks";
import { isStarred, resourceMembershipState, useResourceMemberships } from "@/hooks/useResourceMemberships";
import { isWaitingToStart } from "@/lib/agent-queue-wait";
import { companyAgentsQuery } from "@/lib/company-agents-query";
import { companyProjectsQuery } from "@/lib/company-projects-query";
import { taskPinKey } from "@/lib/navigation-pin-keys";
import { queryKeys } from "@/lib/queryKeys";
import { userProfilePath } from "@/lib/userProfileLinks";
import { usePluginSlots } from "@/plugins/slots";
import { useHasDrafts } from "../commander/drafts";
import { useCommanderEntry } from "../commander/use-commander";
import { workingAgentIds } from "../hud/core-state";
import type { MenuFacts } from "./menu-entries";

const TASK_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Plugins that only provide a sandbox have no settings page of their own (as in the classic settings sidebar). */
const isSandboxProviderOnly = (plugin: PluginRecord) => {
  const drivers = plugin.manifestJson.environmentDrivers ?? [];
  return drivers.length > 0 && drivers.every((driver) => driver.kind === "sandbox_provider");
};

/**
 * What the menu needs to know, from the reads the classic menus use: the same
 * query keys, so whatever another page loaded is there at once and the rest
 * fills in as it arrives. Mounted only while the menu is open.
 */
export function useMenuFacts(): MenuFacts & {
  userId: string | null; togglePin: (key: string) => void; pinError: string | null; retryPins: (() => void) | null;
} {
  const { selectedCompany, companies } = useCompany();
  const company = selectedCompany ?? null;
  const companyId = company?.id ?? null;
  const { preference: theme } = useTheme();
  const commanderName = useCommanderEntry();
  const unsaved = useHasDrafts();
  const commander = commanderName === null ? null : { name: commanderName, unsaved };

  const session = useQuery(accountSessionQueryOptions);
  const user = session.data?.user ?? null;
  const userId = user?.id ?? session.data?.session?.userId ?? null;
  const health = useQuery({ queryKey: queryKeys.health, queryFn: () => healthApi.get(), enabled: false });
  const { hidden, loaded: hiddenLoaded } = useHiddenSettings();
  const hosted = Boolean(useCloudInstance());
  const { data: experimental } = useQuery(experimentalSettingsQueryOptions);

  const active = useMemo(() => companies.filter((other) => other.status !== "archived"), [companies]);
  const { orderedCompanies } = useCompanyOrder({ companies: active, userId });

  const { chats } = useAgentChatNavigation();
  const decisions = useCoordinatorAttentionCount(companyId);
  const badge = useInboxBadge(companyId);
  const { data: runs } = useCompanyLiveRunsQuery(companyId);
  const agentsQuery = useQuery({ ...companyAgentsQuery(companyId ?? ""), enabled: companyId !== null });
  const memberships = useResourceMemberships(companyId);
  const projectsQuery = useQuery({ ...companyProjectsQuery(companyId ?? ""), enabled: companyId !== null });

  const pinned = usePinnedNavigation(companyId, userId);
  const pinnedTaskIds = useMemo(() => {
    if (!companyId) return [];
    const prefix = taskPinKey(companyId, "");
    return pinned.pins.flatMap((key) => key.startsWith(prefix) && TASK_ID.test(key.slice(prefix.length)) ? [key.slice(prefix.length)] : []);
  }, [companyId, pinned.pins]);
  const recent = useRecentTasks({ companyId: session.isSuccess ? companyId : null, userId, pinnedTaskIds });

  const pluginPages = usePluginSlots({ slotTypes: ["companySettingsPage"], companyId, enabled: companyId !== null });
  const showsPlugins = hiddenLoaded && !hidden.has("instance.plugins");
  const plugins = useQuery(companySettingsPluginsQueryOptions(showsPlugins));

  const agents = useMemo(() => {
    if (!agentsQuery.data) return null;
    const working = workingAgentIds(runs ?? []);
    const liveByAgent = new Map<string, number>();
    for (const run of runs ?? []) if (!isWaitingToStart(run)) liveByAgent.set(run.agentId, (liveByAgent.get(run.agentId) ?? 0) + 1);
    return agentsQuery.data
      .filter((agent) => agent.status !== "terminated"
        && (!memberships.isSuccess || resourceMembershipState(memberships.data, "agent", agent.id) !== "left"))
      .map((agent) => ({
        agent,
        working: working.has(agent.id),
        liveRuns: liveByAgent.get(agent.id) ?? 0,
        starred: isStarred(memberships.data, "agent", agent.id),
      }));
  }, [agentsQuery.data, runs, memberships.data, memberships.isSuccess]);

  const projects = useMemo(() => projectsQuery.data?.map((project) => ({
    id: project.id,
    companyId: project.companyId,
    name: project.name,
    urlKey: project.urlKey,
    starred: isStarred(memberships.data, "project", project.id),
  })) ?? null, [projectsQuery.data, memberships.data]);

  const liveRuns = (runs ?? []).filter((run) => !isWaitingToStart(run)).length;

  return {
    commander,
    company: company && { id: company.id, name: company.name, issuePrefix: company.issuePrefix },
    companies: orderedCompanies,
    flags: {
      records: experimental?.enableRecords === true,
      workspaces: experimental?.enableIsolatedWorkspaces === true,
      conferenceRoom: experimental?.enableConferenceRoomChat === true,
      responsibilities: experimental?.enableResponsibilities === true,
      teams: experimental?.enableTeams === true,
    },
    hidden,
    hiddenLoaded,
    hosted,
    // On one's own PC there is a session but no account to leave: the server has no sign-out there.
    signedIn: health.data?.deploymentMode === "authenticated",
    theme,
    counts: {
      unreadChats: chats.data?.filter((chat) => chat.isUnreadForMe).length ?? 0,
      decisions,
      inbox: badge.inbox,
      failedRuns: badge.failedRuns,
      approvals: badge.approvals,
      joinRequests: badge.joinRequests,
      liveRuns,
    },
    agents,
    projects,
    recentTasks: session.isSuccess ? recent.entries : null,
    pins: pinned.pins,
    pinnedTasks: recent.pinnedTasks,
    canPin: pinned.canPin,
    pluginSettingsPages: pluginPages.isLoading ? null : pluginPages.slots
      .filter((slot) => slot.routePath)
      .map((slot) => ({ key: `${slot.pluginKey}:${slot.id}`, label: slot.displayName, routePath: slot.routePath! })),
    systemPlugins: plugins.data
      ? plugins.data.filter((plugin) => !isSandboxProviderOnly(plugin))
        .map((plugin) => ({ id: plugin.id, label: plugin.manifestJson.displayName ?? plugin.packageName }))
      : null,
    // Classic links a profile even before the session is known: /u/me resolves it.
    profilePath: userProfilePath(user),
    userId,
    togglePin: pinned.toggle,
    pinError: pinned.error,
    retryPins: pinned.retry,
  };
}
