import { lazy, Suspense, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { useCompany } from "@/context/CompanyContext";
import { useDialogActions, useDialogState } from "@/context/DialogContext";
import { isOnboardingPath } from "@/lib/onboarding-route";
import { useLocation, useNavigate } from "@/lib/router";
import { useCommandPreferences } from "../preferences";
import { applyCommandTheme } from "./command-theme";
import { Contained } from "./Contained";
import { FullScreenNote } from "./FullScreenButton";
import { useInterfaceShortcut, useTalkKeys } from "./talk";
import { setVoiceFailed, useVoiceWanted } from "./voice-store";

const VoiceHost = lazy(() => import("./VoiceHost"));
const ClassicReturn = lazy(() => import("./ClassicReturn"));
const CommandMenu = lazy(() => import("../menu/CommandMenu"));

/** Sign-in, invitations and similar pages belong to nobody's company yet. */
const OUTSIDE_ROOTS = new Set([
  "auth", "invite", "board-claim", "cli-auth", "mcp-connect", "mcp-device", "dot-connect",
  "assistant-connections", "oauth-handoff", "chat-identity", "tests", "ux-lab",
]);

/** Each part stands alone: one that fails, or is still on its way, leaves the others at work. */
function Part({ children, failed }: { children: ReactNode; failed?: ReactNode }) {
  return <Contained fallback={({ reloading }) => reloading ? null : failed}><Suspense fallback={null}>{children}</Suspense></Contained>;
}

/** Stands in for the assistant when its code cannot run, so nothing waits for it. */
function VoiceFailed() {
  useEffect(() => {
    setVoiceFailed(true);
    return () => setVoiceFailed(false);
  }, []);
  return null;
}

function TalkKeys({ onCommandScreen }: { onCommandScreen: boolean }) {
  useTalkKeys(onCommandScreen);
  return null;
}

/** Leaving classic from its home opens the command screen; every other page stays where it is. */
function useCommandArrival(command: boolean, pathname: string) {
  const navigate = useNavigate();
  const { companies, loading } = useCompany();
  const previous = useRef(command);
  useLayoutEffect(() => {
    if (previous.current === command) return;
    previous.current = command;
    if (!command) return;
    const [first, page, more] = pathname.split("/").filter(Boolean);
    if (!more && (page === "dashboard" || page === "responsibilities")) navigate(`/${first}/command`, { replace: true });
    else if (isOnboardingPath(pathname) && !loading && companies.length === 0) navigate("/", { replace: true });
  }, [command, pathname, companies.length, loading, navigate]);
}

/**
 * Mounted once beside the routes. In the classic interface it only listens for
 * the switch: no theme attribute, no assistant, no graphics.
 */
export function CommandRuntime() {
  const { interfaceMode, persona } = useCommandPreferences();
  const { pathname } = useLocation();
  const { companies, loading } = useCompany();
  const { onboardingOpen, onboardingRouteDismissed } = useDialogState();
  const { closeOnboarding, setOnboardingRouteDismissed } = useDialogActions();
  const settingsNeedVoice = useVoiceWanted();
  const command = interfaceMode === "command";

  useLayoutEffect(() => applyCommandTheme(command ? persona : null), [command, persona]);
  useInterfaceShortcut();
  useCommandArrival(command, pathname);

  const [root = "", page = ""] = pathname.split("/").filter(Boolean);
  if (OUTSIDE_ROOTS.has(root.toLowerCase())) return null;
  const noCompany = !loading && companies.length === 0;
  const onCommandScreen = page.toLowerCase() === "command" || root.toLowerCase() === "command" || (root === "" && (noCompany || loading));
  const wizardOpen = onboardingOpen || (isOnboardingPath(pathname) && !onboardingRouteDismissed);
  const leaveSetup = () => {
    closeOnboarding();
    setOnboardingRouteDismissed(true);
  };

  return (
    <>
      {command || settingsNeedVoice ? <Part failed={<VoiceFailed />}><VoiceHost /></Part> : null}
      {command && !wizardOpen ? <TalkKeys onCommandScreen={onCommandScreen} /> : null}
      {command && !wizardOpen ? <Part><CommandMenu /></Part> : null}
      {/* The setup covers the classic toolbar, and without a company there is none: there the way back floats. */}
      {!command && (noCompany || wizardOpen) ? <Part><ClassicReturn floating onReturn={leaveSetup} /></Part> : null}
      <Part><FullScreenNote /></Part>
    </>
  );
}
