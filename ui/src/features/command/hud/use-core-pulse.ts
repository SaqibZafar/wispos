import { useEffect, useReducer, useRef, useState } from "react";
import { useCompanyLiveEvent } from "@/context/LiveUpdatesProvider";
import { useConnectivity } from "@/lib/connectivity";
import type { CoreAgent, CoreState } from "../contract";
import { alertRemaining, coreState, hasNewBlocking } from "./core-state";
import { useCrew } from "./queries";
import { useVoice } from "./voice-store";

const NO_AGENTS: CoreAgent[] = [];
const FAILED = new Set(["failed", "timed_out"]);

/**
 * What the core shows for a company, from the same cached queries the panels
 * use. `blocking` lists the requests that stop work; null while unknown.
 */
export function useCorePulse(companyId: string | null, blocking: readonly string[] | null = null): { state: CoreState; agents: CoreAgent[] } {
  const connected = useConnectivity().status === "online";
  const voicePhase = useVoice((voice) => voice?.phase ?? null);
  const stepRunning = useVoice((voice) => voice?.activity != null);
  const confirming = useVoice((voice) => voice?.confirmations.some((confirmation) => confirmation.decision === null) ?? false);
  const agents = useCrew(companyId).crew ?? NO_AGENTS;

  const [alertAt, setAlertAt] = useState<number | null>(null);
  const [, expire] = useReducer((count: number) => count + 1, 0);
  useCompanyLiveEvent((event) => {
    if (event.type === "heartbeat.run.status" && FAILED.has(String(event.payload.status))) setAlertAt(Date.now());
  });

  const known = useRef<ReadonlySet<string> | null>(null);
  useEffect(() => {
    if (!blocking) return;
    if (hasNewBlocking(known.current, blocking)) setAlertAt(Date.now());
    known.current = new Set(blocking);
  }, [blocking]);
  // Another company's requests are not news.
  useEffect(() => () => { known.current = null; setAlertAt(null); }, [companyId]);

  useEffect(() => {
    const left = alertRemaining(alertAt, Date.now());
    if (left === 0) return;
    const timer = window.setTimeout(expire, left);
    return () => window.clearTimeout(timer);
  }, [alertAt]);

  const running = agents.filter((agent) => agent.status === "running").length;
  return { state: coreState({ connected, voicePhase, stepRunning, confirming, running, alertAt, now: Date.now() }), agents };
}
