import { Link } from "@/lib/router";
import { CommandCore } from "../core/CommandCore";
import { PERSONAS, type CoreAgent, type CoreState } from "../contract";
import { useCommandPreferences } from "../preferences";
import { Contained } from "./Contained";
import { useTalkPress } from "./talk";
import { getVoiceLevels } from "./voice-store";

function statusLine(state: CoreState, agents: readonly CoreAgent[]) {
  const running = agents.filter((agent) => agent.status === "running").length;
  switch (state) {
    case "offline": return "Not connected";
    case "listening": return "Listening";
    case "thinking": return "One moment";
    case "speaking": return "Speaking";
    case "alert": return "Something needs a look";
    // Without a running agent it is the request that is worked on.
    case "working": return running === 0 ? "Working on your request" : running === 1 ? "1 agent working" : `${running} agents working`;
    case "idle": return "Standing by";
  }
}

/**
 * The small core in the top bar of every page but the command screen, which
 * has the large one: a click goes home, holding it talks.
 */
export function BarCore({ home, state, agents }: { home: string; state: CoreState; agents: CoreAgent[] }) {
  const { persona, quality } = useCommandPreferences();
  const { ownsClick, ...press } = useTalkPress({ clickThrough: true });
  const { name } = PERSONAS[persona];

  return (
    <Link
      to={home}
      className="cmd-barcore"
      data-state={state}
      aria-label={`Command screen. ${name}: ${statusLine(state, agents)}`}
      title={`Command screen. Hold to talk to ${name}.`}
      draggable={false}
      onClick={(event) => { if (ownsClick(event)) event.preventDefault(); }}
      {...press}
    >
      <Contained>
        <CommandCore variant="mini" persona={persona} state={state} agents={agents} getLevels={getVoiceLevels} quality={quality} className="cmd-barcore__view" />
      </Contained>
    </Link>
  );
}
