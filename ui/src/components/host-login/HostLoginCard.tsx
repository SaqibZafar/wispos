import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Loader2 } from "lucide-react";
import type { HostAiLoginAdapterType } from "@paperclipai/shared";
import { ANALYTICS_MASK_CLASS, ANALYTICS_NO_CAPTURE_CLASS } from "@/lib/analytics/privacy";
import { cn } from "@/lib/utils";
import { OnboardingCardField, OnboardingLoginCard } from "../AdapterLoginChrome";
import { ModelSourceMark } from "../onboarding/ModelSourceMark";
import { Button } from "../ui/button";
import type { HostAiLogin } from "./useHostAiLogin";

/** The tool that holds the sign-in, because that is the account people already know from their terminal. */
const TOOL_NAMES: Record<HostAiLoginAdapterType, string> = { claude_local: "Claude", codex_local: "Codex" };

export function hostLoginToolName(adapterType: string): string {
  return TOOL_NAMES[adapterType as HostAiLoginAdapterType] ?? adapterType;
}

const linkClass = "underline underline-offset-2 hover:text-foreground disabled:opacity-50";
const FOCUSABLE = "input:not(:disabled), button:not(:disabled), a[href]";

function SignInButton({ adapterType, label, disabled, onClick }: { adapterType: string; label: string; disabled: boolean; onClick: () => void }) {
  return (
    <Button type="button" disabled={disabled} className="w-fit gap-1 rounded-full py-0 pl-3 pr-6" onClick={onClick}>
      <span aria-hidden="true" className="size-(--sz-30px) shrink-0"><ModelSourceMark type={adapterType} Fallback={Loader2} /></span>
      {label}
    </Button>
  );
}

/**
 * The Claude Code or Codex sign-in on this PC, in one card: who is signed in,
 * and the way to sign in or change the account. The host screen owns what
 * happens next, so using the account is its button, not this card's.
 */
export function HostLoginCard({ adapterType, login, refused = false, disabled = false }: {
  adapterType: HostAiLoginAdapterType;
  login: HostAiLogin;
  /** The provider turned the current sign-in away, so being signed in is not enough. */
  refused?: boolean;
  disabled?: boolean;
}) {
  const tool = hostLoginToolName(adapterType);
  const { status } = login;
  const [code, setCode] = useState("");
  const [changing, setChanging] = useState(false);
  const running = status?.signIn.state === "running";
  const blocked = disabled || login.busy;
  const view = login.checking ? "checking"
    : login.starting && !running ? "starting"
    : !status || (status.signedIn === null && !running) ? "unknown"
      : running ? "running" : status.signedIn ? "signed_in" : "signed_out";
  useEffect(() => {
    setCode("");
    setChanging(false);
  }, [adapterType, running]);

  // The control that was pressed is gone once the view changes; keep keyboard focus in the card.
  const rootRef = useRef<HTMLDivElement>(null);
  const focusInside = useRef(false);
  const shownView = useRef(`${view}:${changing}`);
  useEffect(() => {
    const next = `${view}:${changing}`;
    if (shownView.current === next) return;
    shownView.current = next;
    const active = document.activeElement;
    if (!focusInside.current || (active && active !== document.body && active.isConnected)) return;
    rootRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus({ preventScroll: true });
  }, [view, changing]);

  const failure = login.error ?? (status?.signIn.state === "failed" ? status.signIn.error : null);
  const alert = failure ? <p role="alert" className="px-2 text-xs break-words text-destructive">{failure}</p> : null;
  const card = (instruction: ReactNode, children: ReactNode) => (
    <OnboardingLoginCard revealTogether instruction={instruction}>
      <div className="flex min-w-0 flex-col gap-3">{children}{alert}</div>
    </OnboardingLoginCard>
  );

  const checkingAgain = `Checking the ${tool} sign-in on this PC again.`;
  const signInOrRecheck = (
    <div className="flex flex-wrap items-center gap-3">
      <SignInButton adapterType={adapterType} label="Sign in" disabled={blocked} onClick={login.signIn} />
      <Button type="button" variant="ghost" className="rounded-full" disabled={blocked || login.rechecking} onClick={login.recheck}>
        {login.rechecking ? "Checking…" : "Check again"}
      </Button>
    </div>
  );

  let body: ReactNode;
  let announcement = "";
  if (view === "checking") {
    body = <OnboardingLoginCard revealTogether loading instruction={`Looking for your ${tool} sign-in`}>{null}</OnboardingLoginCard>;
  } else if (view === "starting") {
    announcement = `Opening the ${tool} sign-in page.`;
    body = card("The sign-in page opens in your browser. This can take a few seconds.", <>
      <p className="flex min-h-(--sz-44px) items-center gap-2 px-2 text-sm text-foreground">
        <Loader2 aria-hidden="true" className="size-4 motion-safe:animate-spin" />
        Opening the sign-in page…
      </p>
      <button type="button" className={cn(linkClass, "w-fit px-2 text-xs text-muted-foreground")} disabled={disabled} onClick={login.cancel}>Cancel sign-in</button>
    </>);
  } else if (view === "unknown") {
    const problem = `Couldn’t check the ${tool} sign-in on this PC.`;
    announcement = login.rechecking ? checkingAgain : problem;
    body = card(status?.error ?? problem, signInOrRecheck);
  } else if (view === "running") {
    const submit = () => {
      if (code.trim() && !blocked) login.submitCode(code.trim());
    };
    announcement = `Waiting for you to finish signing in to ${tool} in your browser.`;
    body = card("Finish signing in in your browser. This page continues by itself.", <>
      <div className="flex min-h-(--sz-44px) flex-col gap-3 sm:flex-row sm:items-center">
        <p className="flex shrink-0 items-center gap-2 px-2 text-sm text-foreground">
          <Loader2 aria-hidden="true" className="size-4 motion-safe:animate-spin" />
          Waiting for {tool}…
        </p>
        {status!.signIn.acceptsCode && (
          <div className="grid min-w-0 flex-1 gap-3 sm:grid-cols-(--gtc-13) sm:items-center">
            <OnboardingCardField value={code} onChange={setCode} onSubmit={submit} disabled={blocked} masked
              label={`${tool} sign-in code`} placeholder="Got a code? Paste it here"
              className={cn(ANALYTICS_MASK_CLASS, ANALYTICS_NO_CAPTURE_CLASS)} />
            <Button type="button" disabled={blocked || !code.trim()} onClick={submit}>Submit code</Button>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2 text-xs text-muted-foreground">
        {status!.signIn.url && (
          <a href={status!.signIn.url} target="_blank" rel="noopener noreferrer" className={cn(linkClass, ANALYTICS_NO_CAPTURE_CLASS)}>
            Browser didn’t open? Open the sign-in page
          </a>
        )}
        <button type="button" className={linkClass} disabled={blocked} onClick={login.cancel}>Cancel sign-in</button>
      </div>
    </>);
  } else if (view === "signed_out") {
    announcement = login.rechecking ? checkingAgain : `${tool} isn’t signed in on this PC.`;
    body = card(`${tool} isn’t signed in on this PC yet. Sign in once and your agents can use it.`, signInOrRecheck);
  } else {
    const signedIn = status!;
    const plan = signedIn.plan ? `${signedIn.plan} plan` : signedIn.method === "api_key" ? "API key" : null;
    announcement = `${tool} is signed in on this PC${signedIn.account ? ` as ${signedIn.account}` : ""}.`;
    body = card(
      refused
        ? `${tool} is signed in on this PC, but the provider turned the last request away. Sign in again to refresh it.`
        : `${tool} is signed in on this PC. Your agents use the same account.`,
      <>
        <div className="flex min-h-(--sz-44px) items-center gap-3 px-2">
          <span aria-hidden="true" className="size-(--sz-30px) shrink-0"><ModelSourceMark type={adapterType} Fallback={Check} /></span>
          <div className={cn("min-w-0 flex-1 text-sm", ANALYTICS_MASK_CLASS)}>
            <p className="truncate text-foreground" title={signedIn.account ?? undefined}>{signedIn.account ?? "Signed in"}</p>
            {plan && <p className="text-xs text-muted-foreground">{plan}</p>}
          </div>
          {!refused && <Check aria-hidden="true" className="size-4 shrink-0 text-(--status-task-icon-done)" />}
        </div>
        {refused ? <SignInButton adapterType={adapterType} label="Sign in again" disabled={blocked} onClick={login.signIn} />
          : changing ? (
            <div className="grid gap-3 px-2 text-xs text-muted-foreground">
              <p>A new sign-in replaces this account for {tool} everywhere on this PC, including your terminal.</p>
              <div className="flex flex-wrap items-center gap-3">
                <SignInButton adapterType={adapterType} label="Sign in" disabled={blocked} onClick={login.signIn} />
                <Button type="button" variant="ghost" className="rounded-full" onClick={() => setChanging(false)}>Keep this account</Button>
              </div>
            </div>
          ) : (
            <button type="button" className={cn(linkClass, "w-fit px-2 text-xs text-muted-foreground")} disabled={blocked} onClick={() => setChanging(true)}>
              Use a different account
            </button>
          )}
      </>,
    );
  }

  return (
    <div
      ref={rootRef}
      className="min-w-0"
      onFocus={() => { focusInside.current = true; }}
      onBlur={(event) => {
        if (event.relatedTarget) focusInside.current = event.currentTarget.contains(event.relatedTarget);
      }}
    >
      {/* One region for every state, so each change is announced once. */}
      <p role="status" className={cn("sr-only", ANALYTICS_MASK_CLASS)}>{announcement}</p>
      {body}
    </div>
  );
}
