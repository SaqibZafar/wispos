import type { ReactNode } from "react";
import { useConnectivity, useConnectivityStore } from "@/lib/connectivity";
import { Link } from "@/lib/router";
import { useCrew, useRequests } from "./queries";
import { useSpoken } from "./use-spoken";

/** A situation that has to be understood before anything else on the screen. */
export function Notice({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <>
      <p className="cmd-caption__line">{title}</p>
      {children ? <p className="cmd-caption__body">{children}</p> : null}
      {action}
    </>
  );
}

function Outage({ status }: { status: "reconnecting" | "offline" }) {
  const store = useConnectivityStore();
  return (
    <Notice
      title={status === "offline" ? "This computer is offline" : "WispOS is not answering"}
      action={<button type="button" className="cmd-button" onClick={() => store.probeNow()}>Try now</button>}
    >
      {status === "offline" ? "Everything continues by itself when the connection is back." : "Trying again by itself. The panels show the last known state."}
    </Notice>
  );
}

/** The state of the company in one sentence, from the same numbers the panels show. */
export function Briefing({ companyId }: { companyId: string }) {
  const { crew } = useCrew(companyId);
  const { requests } = useRequests(companyId);
  if (!crew && !requests) return null;
  const [first, second, ...others] = crew?.filter((agent) => agent.status === "running") ?? [];
  const work = !crew ? null
    : !first ? "Nobody is working right now."
      : !second ? `${first.name} is working.`
        : others.length === 0 ? `${first.name} and ${second.name} are working.`
          : `${others.length + 2} agents are working.`;
  return (
    <p className="cmd-caption__line">
      {work}{" "}
      {requests === null ? null
        : requests.length === 0 ? "Nothing needs you."
          : <Link to="/decisions">{requests.length === 1 ? "One thing needs you." : `${requests.length} things need you.`}</Link>}
    </p>
  );
}

const WAITING = { listening: "Listening…", thinking: "One moment…", speaking: "", said: "" };

/** Under the core: what is being said, or else what the screen has to tell you. */
export function Caption({ children, action }: { children: ReactNode; action?: ReactNode }) {
  const { status } = useConnectivity();
  const spoken = useSpoken();
  return (
    <div className="cmd-caption" data-who={spoken?.who} data-phase={spoken?.phase}>
      {/* Replies are announced by the conversation log, so they are not read twice. */}
      <div className="cmd-caption__text" aria-live={spoken?.who === "assistant" ? "off" : "polite"}>
        {/* A long reply is cut at three lines; pointing at it shows the rest, and the conversation keeps all of it. */}
        {spoken ? <p className="cmd-caption__line" title={spoken.text || undefined}><span>{spoken.text || WAITING[spoken.phase]}</span></p>
          : status !== "online" ? <Outage status={status} />
            : children}
      </div>
      {status === "online" ? action : null}
    </div>
  );
}
