import { useEffect, useMemo, useRef } from "react";
import { cn } from "@/lib/utils";
import type { CommandCoreProps, CoreAgent } from "../contract";
import { visibleAgents } from "./agent-orbits";
import { AgentLabels } from "./labels";
import type { CoreDebug, CoreStats } from "./protocol";
import { CoreView } from "./view";
import "./core.css";

/** Extras for the standalone preview; the app never sets them. */
export interface CoreBench {
  debug?: CoreDebug;
  mode?: "worker" | "page" | "orb";
  onStats?: (stats: CoreStats, gpu: string) => void;
}

const STATUS: Record<CoreAgent["status"], string> = {
  idle: "idle", running: "running", paused: "paused", error: "needs attention",
};

const sameAgents = (a: readonly CoreAgent[], b: readonly CoreAgent[]) =>
  a.length === b.length && a.every((agent, i) => agent.id === b[i].id && agent.status === b[i].status && agent.name === b[i].name);

/** Callers may rebuild the list on every render; the scene only follows real changes. */
function useSteadyAgents(agents: readonly CoreAgent[]) {
  const steady = useRef(agents);
  if (!sameAgents(steady.current, agents)) steady.current = agents;
  return steady.current;
}

export function CommandCore({
  persona, state, agents, getLevels, quality, variant = "full", onAgentSelect, className, bench,
}: CommandCoreProps & { bench?: CoreBench }) {
  const host = useRef<HTMLDivElement>(null);
  const names = useRef<HTMLDivElement>(null);
  const view = useRef<CoreView | null>(null);
  const labels = useRef<AgentLabels | null>(null);
  const mini = variant === "mini";
  const steady = useSteadyAgents(agents);
  const { shown, rest } = useMemo(() => visibleAgents(mini ? [] : steady), [mini, steady]);

  const latest = useRef({ persona, state, quality, getLevels, bench });
  latest.current = { persona, state, quality, getLevels, bench };

  useEffect(() => {
    if (!host.current) return;
    const { persona, state, quality, bench } = latest.current;
    labels.current = names.current ? new AgentLabels(names.current) : null;
    view.current = new CoreView({
      host: host.current,
      look: { persona, state, quality, mini },
      getLevels: () => latest.current.getLevels(),
      labels: labels.current,
      debug: bench?.debug,
      mode: bench?.mode,
      onStats: (stats, gpu) => latest.current.bench?.onStats?.(stats, gpu),
    });
    return () => {
      view.current?.dispose();
      labels.current?.dispose();
      view.current = null;
      labels.current = null;
    };
  }, [mini]);

  useEffect(() => view.current?.setLook({ persona, state, quality, mini }), [persona, state, quality, mini]);
  useEffect(() => {
    labels.current?.collect();
    view.current?.setAgents(shown, rest);
  }, [shown, rest, mini]);

  return (
    <div ref={host} className={cn("command-core", className)} data-persona={persona} data-state={state}>
      {!mini && (
        <div ref={names} className="command-core__agents" role="group" aria-label="Agents">
          {shown.map((agent) => (
            <button
              key={agent.id}
              type="button"
              className="command-core__agent"
              data-agent={agent.id}
              data-status={agent.status}
              aria-label={`${agent.name}, ${STATUS[agent.status]}`}
              onClick={() => onAgentSelect?.(agent.id)}
            >
              <span className="command-core__name">{agent.name}</span>
            </button>
          ))}
          {rest > 0 && (
            <div className="command-core__agent" data-bundle>
              <span className="command-core__name">{`${rest} more`}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
