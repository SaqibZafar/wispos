import type { ReactNode } from "react";
import type { Company } from "@paperclipai/shared";
import { useConnectivity, useConnectivityStore } from "@/lib/connectivity";
import { Link } from "@/lib/router";
import { standstill } from "./core-state";
import { Announcer, ExchangeView } from "./Exchange";
import { useCrew, useRequests } from "./queries";
import type { Exchange } from "./use-spoken";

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
export function Briefing({ company }: { company: Company }) {
  const { crew } = useCrew(company.id);
  const { requests } = useRequests(company.id);
  if (!crew && !requests) return null;
  const [first, second, ...others] = crew?.filter((agent) => agent.status === "running") ?? [];
  const stopped = standstill(company);
  const work = stopped ?? (!crew ? null
    : !first ? "Nobody is working right now."
      : !second ? `${first.name} is working.`
        : others.length === 0 ? `${first.name} and ${second.name} are working.`
          : `${others.length + 2} agents are working.`);
  return (
    <p className="cmd-caption__line">
      {work}{" "}
      {requests === null || (stopped && requests.length === 0) ? null
        : requests.length === 0 ? "Nothing needs you."
          : <Link to="/decisions">{requests.length === 1 ? "One thing needs you." : `${requests.length} things need you.`}</Link>}
    </p>
  );
}

/** Under the core: what is being said, or else what the screen has to tell you. */
export function Caption({ exchange, conversation, children, action }: { exchange: Exchange | null; conversation: string; children: ReactNode; action?: ReactNode }) {
  const { status } = useConnectivity();
  return (
    <div className="cmd-caption">
      {exchange ? <ExchangeView exchange={exchange} place="screen" conversation={conversation} />
        : <div className="cmd-caption__text">{status !== "online" ? <Outage status={status} /> : children}</div>}
      {status === "online" ? action : null}
      <Announcer answer={exchange?.answer ?? null} />
    </div>
  );
}
