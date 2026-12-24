import "./hud.css";
import { useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { healthApi } from "@/api/health";
import { AiProviderConnectHostDialog } from "@/components/ai-connections/AiProviderConnectHostDialog";
import { BoardDialogs } from "@/components/BoardDialogs";
import { CloudTrialGate } from "@/components/CloudTrialGate";
import { useSuppressConnectionBanner } from "@/components/ConnectionStatusBanner";
import { DeferredCommandPalette } from "@/components/DeferredCommandPalette";
import { PluginAppShellOverlays } from "@/components/PluginAppShellOverlays";
import { ToastViewport } from "@/components/ToastViewport";
import { useBreadcrumbs } from "@/context/BreadcrumbContext";
import { useCompany } from "@/context/CompanyContext";
import { useDialogActions } from "@/context/DialogContext";
import { useCloudInstance } from "@/hooks/useCloudInstance";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import { ANALYTICS_MASK_CLASS } from "@/lib/analytics/privacy";
import { queryKeys } from "@/lib/queryKeys";
import { Navigate, useNavigate } from "@/lib/router";
import { cn } from "@/lib/utils";
import { NotFoundPage } from "@/pages/NotFound";
import { commanderPath } from "../commander/path";
import { CommandCore } from "../core/CommandCore";
import { PERSONAS } from "../contract";
import { toggleCommandMenu } from "../menu/menu-store";
import { useCommandPreferences } from "../preferences";
import { Briefing, Caption, Notice } from "./Caption";
import { CommandBar } from "./CommandBar";
import { Contained } from "./Contained";
import { isLong, Suggestions } from "./Exchange";
import { useMakeRoom } from "./make-room";
import { ActivityPanel } from "./panels/ActivityPanel";
import { AgentsPanel } from "./panels/AgentsPanel";
import { AttentionPanel } from "./panels/AttentionPanel";
import { OverviewPanel } from "./panels/OverviewPanel";
import { TasksPanel } from "./panels/TasksPanel";
import { blockingIds, useCrew, useRequests } from "./queries";
import { agentSetupOptions } from "./setup-options";
import { interfaceSettingsPath, TopBar } from "./TopBar";
import { useCorePulse } from "./use-core-pulse";
import { useRouteCompany } from "./use-route-company";
import { useExchange } from "./use-spoken";
import { getVoiceLevels } from "./voice-store";
import { AssistantPanel, greeting, SetupPanel } from "./Welcome";

/** The dialogs and notices that Layout mounts for every other page. */
function Overlays() {
  const { data: health } = useQuery({ queryKey: queryKeys.health, queryFn: () => healthApi.get(), enabled: false });
  return (
    <>
      <DeferredCommandPalette />
      <BoardDialogs />
      <CloudTrialGate />
      <AiProviderConnectHostDialog />
      <div className="cmd-toasts"><ToastViewport /></div>
      <PluginAppShellOverlays localTrusted={health?.deploymentMode === "local_trusted"} />
    </>
  );
}

/** The quick search opens on its own shortcut; "/" asks for it the same way Layout does. */
const openSearch = () => {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true }));
};

export default function CommandScreen() {
  const route = useRouteCompany();
  const { persona, quality } = useCommandPreferences();
  const { retryCompanies } = useCompany();
  const { openOnboarding, openNewIssue } = useDialogActions();
  const { setBreadcrumbs } = useBreadcrumbs();
  const cloud = useCloudInstance();
  const navigate = useNavigate();
  const screen = useRef<HTMLDivElement>(null);

  const company = route.kind === "ready" ? route.company : null;
  const companyId = company?.id ?? null;
  const { requests } = useRequests(companyId);
  const blocking = useMemo(() => requests && blockingIds(requests), [requests]);
  const { state, agents } = useCorePulse(companyId, blocking);
  const { query: roster, crew } = useCrew(companyId);
  const exchange = useExchange();
  // A long answer, or a question for the operator, needs the room below the core.
  const crowded = Boolean((exchange?.words && exchange.answer && isLong(exchange.answer.text)) || exchange?.confirmations.length);
  useMakeRoom(screen, crowded);

  useSuppressConnectionBanner();
  useEffect(() => {
    setBreadcrumbs([{ label: "Command" }]);
    // The next page shows its own title, never this one while it loads.
    return () => setBreadcrumbs([]);
  }, [setBreadcrumbs]);

  // The same keys as on every other page of the view, where Layout wires them.
  useKeyboardShortcuts({
    onNewIssue: openNewIssue,
    onSearch: openSearch,
    onToggleSidebar: toggleCommandMenu,
    onGoToInbox: useCallback(() => navigate("/inbox"), [navigate]),
  });

  const openAgent = useCallback((agentId: string) => navigate(`/agents/${agentId}`), [navigate]);
  const createFirstAgent = () => {
    if (!companyId) return;
    openOnboarding(agentSetupOptions(companyId, roster.data));
  };

  if (route.kind === "unknown") {
    return <main className="h-dvh overflow-y-auto bg-background px-4"><NotFoundPage scope="invalid_company_prefix" requestedPrefix={route.prefix} /></main>;
  }
  // Cloud creates organizations on its own site, and its setup page explains that.
  if (route.kind === "none" && cloud) return <Navigate to="/onboarding" replace />;

  const settings = interfaceSettingsPath(company !== null);
  const { name } = PERSONAS[persona];
  const noAgents = company !== null && crew?.length === 0;
  let caption: ReactNode = null;
  let action: ReactNode = null;
  if (route.kind === "none") {
    caption = <Notice title={greeting()}>Name your organization and create its first agent. <span>{name} answers already: ask anything below.</span></Notice>;
    action = <button type="button" className="cmd-button" data-primary data-large onClick={() => openOnboarding()}>Start setup</button>;
  } else if (route.kind === "unavailable") {
    caption = <Notice title="Your organizations could not be loaded">WispOS answered, but not with the list.</Notice>;
    action = <button type="button" className="cmd-button" onClick={() => void retryCompanies()}>Try again</button>;
  } else if (noAgents) {
    caption = <Notice title={`${company.name} has no agents yet`}>Create the first one. It can start on a task right away. <span>{name} answers already: ask anything below.</span></Notice>;
    action = <button type="button" className="cmd-button" data-primary data-large onClick={createFirstAgent}>Create your first agent</button>;
  } else if (company) {
    caption = <><Briefing company={company} /><Suggestions stopped={company.status === "paused" ? company.name : null} /></>;
  }

  return (
    <>
    <div
      ref={screen}
      className={cn("cmd-screen", ANALYTICS_MASK_CLASS)}
      data-state={state}
      data-lead={action ? "" : undefined}
      data-crowded={agents.length > 10 || undefined}
      data-make-room={crowded || undefined}
    >
      <a href="#command-message" className="cmd-skip">Skip to the message field</a>
      <TopBar company={company} />
      <main className="cmd-main" id="main-content" tabIndex={-1}>
        <h1 className="sr-only">{company ? `${company.name}, command` : "Command"}</h1>
        <div className="cmd-core">
          <Contained>
            <CommandCore persona={persona} state={state} agents={agents} getLevels={getVoiceLevels} quality={quality} onAgentSelect={openAgent} className="cmd-core__view" />
          </Contained>
        </div>
        {company ? (
          <>
            <div className="cmd-column" data-side="right" key={`right-${company.id}`}>
              <AttentionPanel companyId={company.id} />
              <ActivityPanel companyId={company.id} />
            </div>
            <div className="cmd-column" data-side="left" key={`left-${company.id}`}>
              <OverviewPanel companyId={company.id} />
              <AgentsPanel companyId={company.id} onHire={createFirstAgent} />
              <TasksPanel companyId={company.id} />
            </div>
          </>
        ) : route.kind === "none" ? (
          <>
            <div className="cmd-column" data-side="left"><SetupPanel /></div>
            <div className="cmd-column" data-side="right"><AssistantPanel settings={settings} /></div>
          </>
        ) : null}
      </main>
      <div className="cmd-foot">
        <Caption exchange={exchange} conversation={commanderPath(company !== null)} action={action}>{caption}</Caption>
        <CommandBar settings={settings} />
      </div>
    </div>
    <Overlays />
    </>
  );
}
