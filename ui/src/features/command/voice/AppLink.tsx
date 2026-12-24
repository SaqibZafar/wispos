import { useContext, useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useAccountIdentity } from "@/api/companies-query";
import { describeError } from "@/api/errors";
import { usePrimaryAgentPresentation } from "@/components/primary-agent/PrimaryAgentPresentation";
import { VoiceCallContext } from "@/components/voice/VoiceCallContext";
import { useCompany } from "@/context/CompanyContext";
import { useDialogActions } from "@/context/DialogContext";
import { useCompanyLiveEvent, useHasCompanyLiveConnection } from "@/context/LiveUpdatesProvider";
import { useResolvedViewerId } from "@/hooks/useResolvedViewerId";
import { companyAgentsQuery } from "@/lib/company-agents-query";
import { companyProjectsQuery } from "@/lib/company-projects-query";
import { isAgentTaskTarget } from "@/lib/company-members";
import { useNavigate } from "@/lib/router";
import { agentUrl, projectUrl } from "@/lib/utils";
import { experimentalSettingsQueryOptions } from "@/api/companies-query";
import type { HealthStatus } from "@/api/health";
import { queryKeys } from "@/lib/queryKeys";
import { setAttendedChats } from "../attended-chats";
import { agentSetupOptions } from "../hud/setup-options";
import { isDestinationAvailable, type Destination } from "../menu/destinations";
import { openCommandMenu } from "../menu/menu-store";
import { getCommandPreferences, useCommandPreferences } from "../preferences";
import type { Assistant } from "./assistant";
import { readStatus, readWaiting } from "./brain/app-data";
import { markAnswerRead, refreshChat } from "./brain/chat-gateway";
import { ReplyFollower } from "./brain/ReplyFollower";
import { plainText } from "./logic/words";

/** The command palette listens for its own shortcut, so asking for it is pressing that. */
const openPalette = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));

/** By name or by address key: what is loaded is enough, and only a name not found there costs a request. */
async function findNamed(client: QueryClient, companyId: string, type: "agent" | "project" | "any", name: string) {
  const matches = (item: { name: string; urlKey?: string | null }) => plainText(item.name) === name || plainText(item.urlKey ?? "") === name;
  if (type !== "project") {
    const query = companyAgentsQuery(companyId);
    const agents = client.getQueryData(query.queryKey) ?? await client.fetchQuery(query);
    const agent = agents.find(matches);
    if (agent) return { name: agent.name, path: agentUrl(agent) };
  }
  if (type !== "agent") {
    const query = companyProjectsQuery(companyId, { includeArchived: true });
    const projects = client.getQueryData(query.queryKey) ?? await client.fetchQuery(query);
    const project = projects.find((item) => !item.archivedAt && matches(item)) ?? projects.find(matches);
    if (project) return { name: project.name, path: projectUrl(project) };
  }
  return null;
}

/** The menu's own conditions, read when a page is asked for: health is always in the cache, the experimental settings only cost a request the first time. */
async function canOpen(client: QueryClient, destination: Destination) {
  const health = client.getQueryData<HealthStatus>(queryKeys.health);
  const experimental = destination.flag
    ? client.getQueryData<Awaited<ReturnType<typeof experimentalSettingsQueryOptions.queryFn>>>(experimentalSettingsQueryOptions.queryKey) ?? await client.fetchQuery(experimentalSettingsQueryOptions).catch(() => null)
    : null;
  return isDestinationAvailable(destination, {
    flags: {
      records: experimental?.enableRecords === true,
      workspaces: experimental?.enableIsolatedWorkspaces === true,
      conferenceRoom: experimental?.enableConferenceRoomChat === true,
      responsibilities: experimental?.enableResponsibilities === true,
    },
    hidden: new Set(health?.hiddenSettings ?? []),
    hosted: Boolean(health?.cloud),
  });
}

/** Tells the assistant about the app around it, and lends it the app's own ways of doing things. */
export function AppLink({ assistant }: { assistant: Assistant }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const { openOnboarding, openNewIssue, openNewAgent, openNewProject, openNewGoal } = useDialogActions();
  const {
    companies, selectedCompany, setSelectedCompanyId, loading: companiesLoading, companyListUnavailable, error: companiesError,
  } = useCompany();
  const companyId = selectedCompany?.id ?? null;
  const primary = usePrimaryAgentPresentation(companyId);
  const { data: roster } = useQuery({ ...companyAgentsQuery(companyId ?? ""), enabled: companyId !== null });
  const { userId } = useAccountIdentity();
  const { userId: viewerId } = useResolvedViewerId();
  const liveEvents = useHasCompanyLiveConnection(companyId);
  const call = useContext(VoiceCallContext);
  const preferences = useCommandPreferences();
  const followedRuns = useSyncExternalStore(assistant.followedRuns.subscribe, assistant.followedRuns.get);

  const agent = primary?.primaryAgent;
  const hasAgents = roster?.some(isAgentTaskTarget) ?? false;

  useLayoutEffect(() => assistant.setApp({
    accountId: userId,
    company: selectedCompany && { id: selectedCompany.id, name: selectedCompany.name },
    agent: agent ? { id: agent.id, name: agent.name, paused: agent.status === "paused" } : null,
    hasAgents,
    loading: companiesLoading || (companyId !== null && (!primary || primary.loading === true)),
    problem: companyListUnavailable ? describeError(companiesError).body : primary?.error ?? null,
    liveEvents,
    microphoneInUse: call?.active ?? false,
    readStatus: () => readStatus(client, companyId ?? ""),
    readWaiting: () => readWaiting(client, companyId ?? "", viewerId),
    open: (path) => navigate(path),
    back: () => navigate(-1),
    openSetup: () => openOnboarding(companyId ? agentSetupOptions(companyId, roster) : {}),
    messageSent: (target, chatId) => refreshChat(client, userId, target, chatId),
    isWatched: () => document.visibilityState === "visible" && document.hasFocus(),
    answerRead: (target, chatId, commentId) => void markAnswerRead(client, userId, target, chatId, commentId),
    canOpen: (destination) => canOpen(client, destination),
    openMenu: openCommandMenu,
    openDialog: (what) => ({
      task: () => openNewIssue(), agent: openNewAgent, project: openNewProject, goal: () => openNewGoal(), organization: () => openOnboarding({ initialStep: 1 }),
    })[what](),
    openPalette,
    openLink: (url) => window.open(url, "_blank", "noopener,noreferrer"),
    findNamed: (type, name) => companyId ? findNamed(client, companyId, type, name) : Promise.resolve(null),
    organizations: companies.filter((company) => company.status !== "archived"),
    switchOrganization: (id) => {
      const company = companies.find((item) => item.id === id);
      if (!company) return;
      setSelectedCompanyId(id);
      navigate(`/${company.issuePrefix}/${getCommandPreferences().interfaceMode === "command" ? "command" : "dashboard"}`);
    },
  }));

  useLayoutEffect(() => assistant.configure(), [assistant, preferences]);

  useCompanyLiveEvent(assistant.receiveLiveEvent);

  useEffect(() => {
    setAttendedChats(assistant.attends);
    return () => setAttendedChats(null);
  }, [assistant]);

  useEffect(() => {
    const { mediaDevices } = navigator;
    mediaDevices?.addEventListener("devicechange", assistant.devicesChanged);
    return () => mediaDevices?.removeEventListener("devicechange", assistant.devicesChanged);
  }, [assistant]);

  return followedRuns.map(({ companyId: owner, run }) =>
    <ReplyFollower key={run.id} companyId={owner} run={run} onTranscript={assistant.receiveTranscript} />);
}
