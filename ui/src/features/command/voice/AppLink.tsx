import { useContext, useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAccountIdentity } from "@/api/companies-query";
import { describeError } from "@/api/errors";
import { usePrimaryAgentPresentation } from "@/components/primary-agent/PrimaryAgentPresentation";
import { VoiceCallContext } from "@/components/voice/VoiceCallContext";
import { useCompany } from "@/context/CompanyContext";
import { useDialogActions } from "@/context/DialogContext";
import { useCompanyLiveEvent, useHasCompanyLiveConnection } from "@/context/LiveUpdatesProvider";
import { useResolvedViewerId } from "@/hooks/useResolvedViewerId";
import { companyAgentsQuery } from "@/lib/company-agents-query";
import { isAgentTaskTarget } from "@/lib/company-members";
import { onboardingStepForCompany } from "@/lib/onboarding-route";
import { useNavigate } from "@/lib/router";
import { useCommandPreferences } from "../preferences";
import type { Assistant } from "./assistant";
import { readStatus, readWaiting } from "./brain/app-data";
import { refreshChat } from "./brain/chat-gateway";
import { ReplyFollower } from "./brain/ReplyFollower";

/** Tells the assistant about the app around it, and lends it the app's own ways of doing things. */
export function AppLink({ assistant }: { assistant: Assistant }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const { openOnboarding } = useDialogActions();
  const { selectedCompany, loading: companiesLoading, companyListUnavailable, error: companiesError } = useCompany();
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
    openSetup: () => openOnboarding(companyId && !hasAgents ? { initialStep: onboardingStepForCompany(), companyId } : {}),
    messageSent: (target, chatId) => refreshChat(client, userId, target, chatId),
  }));

  useLayoutEffect(() => assistant.configure(), [assistant, preferences]);

  useCompanyLiveEvent(assistant.receiveLiveEvent);

  useEffect(() => {
    const { mediaDevices } = navigator;
    mediaDevices?.addEventListener("devicechange", assistant.devicesChanged);
    return () => mediaDevices?.removeEventListener("devicechange", assistant.devicesChanged);
  }, [assistant]);

  return followedRuns.map(({ companyId: owner, run }) =>
    <ReplyFollower key={run.id} companyId={owner} run={run} onTranscript={assistant.receiveTranscript} />);
}
