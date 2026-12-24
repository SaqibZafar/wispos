import type { Company } from "@paperclipai/shared";
import type { CoreAgent, CoreState, VoiceAssistant } from "../contract";

/** How long a failure or a new blocking request colours the core. */
export const ALERT_HOLD_MS = 9_000;

export interface CoreSignals {
  /** The page can reach the WispOS server. */
  connected: boolean;
  /** Null while no voice assistant is mounted. */
  voicePhase: VoiceAssistant["phase"] | null;
  /** The commander is carrying out a step of a request. */
  stepRunning: boolean;
  /** An action waits for the operator's word. */
  confirming: boolean;
  /** Agents with a run in progress right now. */
  running: number;
  /** When the latest failure or blocking request appeared. */
  alertAt: number | null;
  now: number;
}

/**
 * Outage first, then the conversation: listening and speaking, a question for
 * the operator, a step of the request, thinking. Then news, then work in progress.
 */
export function coreState({ connected, voicePhase, stepRunning, confirming, running, alertAt, now }: CoreSignals): CoreState {
  if (!connected) return "offline";
  if (voicePhase === "listening" || voicePhase === "speaking") return voicePhase;
  if (confirming) return "alert";
  if (stepRunning) return "working";
  if (voicePhase === "thinking") return voicePhase;
  if (alertRemaining(alertAt, now) > 0) return "alert";
  return running > 0 ? "working" : "idle";
}

/** Milliseconds until an alert has been shown long enough; 0 when there is none. */
export function alertRemaining(alertAt: number | null, now: number): number {
  if (alertAt === null) return 0;
  return Math.min(ALERT_HOLD_MS, Math.max(0, alertAt + ALERT_HOLD_MS - now));
}

/** True for blocking requests that arrived since the last look. The first look only sets the baseline. */
export function hasNewBlocking(known: ReadonlySet<string> | null, blocking: readonly string[]): boolean {
  return known !== null && blocking.some((id) => !known.has(id));
}

/** Why nothing new starts in an organization, in a sentence; null while it may work. Its agents only look idle otherwise. */
export function standstill({ name, status, pauseReason }: Pick<Company, "name" | "status" | "pauseReason">): string | null {
  if (status !== "paused") return null;
  return pauseReason === "budget" ? `${name} has used up its budget, so nothing new starts.` : `${name} is stopped. Nothing new starts until you let it work again.`;
}

interface AgentLike {
  id: string;
  name: string;
  status: string;
  pauseReason?: string | null;
}

interface RunLike {
  agentId: string;
  status: string;
  startedAt?: string | Date | null;
}

/** An agent that is still being set up or was let go is not part of the crew. */
const isHired = (agent: AgentLike) => agent.status !== "terminated" && agent.pauseReason !== "setup";

/** Agents with a started run. A queued run that waits for a slot is not work in progress. */
export function workingAgentIds(runs: readonly RunLike[]): Set<string> {
  return new Set(runs.filter((run) => run.status === "running" || (run.status === "queued" && run.startedAt))
    .map((run) => run.agentId));
}

export function toCoreAgents(agents: readonly AgentLike[], runs: readonly RunLike[]): CoreAgent[] {
  const working = workingAgentIds(runs);
  return agents.filter(isHired).map(({ id, name, status }) => ({
    id,
    name,
    status: working.has(id) || status === "running" ? "running"
      : status === "error" ? "error"
        : status === "paused" || status === "pending_approval" ? "paused"
          : "idle",
  }));
}
