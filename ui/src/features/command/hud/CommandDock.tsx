import "./hud.css";
import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Square, X } from "lucide-react";
import { useCompany } from "@/context/CompanyContext";
import { ANALYTICS_MASK_CLASS } from "@/lib/analytics/privacy";
import { Link } from "@/lib/router";
import { CommandCore } from "../core/CommandCore";
import { PERSONAS, type CoreAgent, type CoreState } from "../contract";
import { useCommandPreferences } from "../preferences";
import { Contained } from "./Contained";
import { useDockSlot, type DockPlace } from "./dock-slot";
import { MicButton } from "./MicButton";
import { interfaceSettingsPath } from "./TopBar";
import { useTalkPress } from "./talk";
import { useCorePulse } from "./use-core-pulse";
import { useSpoken } from "./use-spoken";
import { getVoice, getVoiceLevels } from "./voice-store";

function statusLine(state: CoreState, agents: readonly CoreAgent[]) {
  const running = agents.filter((agent) => agent.status === "running").length;
  switch (state) {
    case "offline": return "Not connected";
    case "listening": return "Listening";
    case "thinking": return "One moment";
    case "speaking": return "Speaking";
    case "alert": return "Something needs a look";
    case "working": return running === 1 ? "1 agent working" : `${running} agents working`;
    case "idle": return "Standing by";
  }
}

const EDGE = 12;

/** What you say and what comes back, beside the dock, for as long as it matters. */
function Said({ dock, name }: { dock: RefObject<HTMLElement | null>; name: string }) {
  const heard = useSpoken();
  const [closed, setClosed] = useState<string>();
  const [place, setPlace] = useState<CSSProperties>();
  const spoken = heard?.turn && heard.turn === closed ? null : heard;
  const visible = spoken !== null;
  useLayoutEffect(() => {
    if (!visible) return;
    const measure = () => {
      const box = dock.current?.getBoundingClientRect();
      if (!box) return;
      // The phone navigation, and the dock in it, may be scrolled away.
      const bottom = Math.max(0, window.innerHeight - box.top) + EDGE;
      setPlace(box.left + box.width / 2 < window.innerWidth / 2
        ? { bottom, left: Math.max(EDGE, box.left) }
        : { bottom, right: Math.max(EDGE, window.innerWidth - box.right) });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [visible, dock]);

  return createPortal(
    <div className={ANALYTICS_MASK_CLASS} role="status">
      {spoken && place ? (
        <div className="cmd-said" data-who={spoken.who} data-phase={spoken.phase} style={place}>
          <p className="cmd-said__who">
            <b>{spoken.who === "operator" ? "You" : name}</b>
            {spoken.phase === "said" ? (
              <button type="button" aria-label="Close" onClick={() => setClosed(spoken.turn)}><X aria-hidden="true" /></button>
            ) : spoken.phase !== "listening" ? (
              <button type="button" onClick={() => getVoice()?.interrupt()}><Square aria-hidden="true" /> Stop</button>
            ) : null}
          </p>
          <p className="cmd-said__text">{spoken.text || (spoken.phase === "listening" ? "Listening…" : "One moment…")}</p>
        </div>
      ) : null}
    </div>,
    document.body,
  );
}

function Dock({ place }: { place: DockPlace | "floating" }) {
  const { persona, quality } = useCommandPreferences();
  const { selectedCompany } = useCompany();
  const { state, agents } = useCorePulse(selectedCompany?.id ?? null);
  const { ownsClick, ...press } = useTalkPress({ clickThrough: true });
  const dock = useRef<HTMLDivElement>(null);
  const { name } = PERSONAS[persona];
  const status = statusLine(state, agents);
  const roomy = place === "sidebar";

  return (
    <>
      <div ref={dock} className="cmd-dock" data-place={place} data-state={state}>
        <Link
          to={selectedCompany ? `/${selectedCompany.issuePrefix}/command` : "/"}
          className="cmd-dock__home"
          aria-label={`Command screen. ${name}: ${status}`}
          title="Back to the command screen. Hold to talk."
          draggable={false}
          onClick={(event) => { if (ownsClick(event)) event.preventDefault(); }}
          {...press}
        >
          <span className="cmd-dock__orb">
            <Contained>
              <CommandCore variant="mini" persona={persona} state={state} agents={agents} getLevels={getVoiceLevels} quality={quality} className="cmd-dock__core" />
            </Contained>
          </span>
          {roomy ? <span className="cmd-dock__text"><b>{name}</b><span>{status}</span></span> : null}
        </Link>
        {roomy ? <MicButton settings={interfaceSettingsPath(selectedCompany !== null)} /> : null}
      </div>
      <Said dock={dock} name={name} />
    </>
  );
}

/** Keeps the assistant at hand on every page but its own: in the navigation, or floating where there is none. */
export default function CommandDock() {
  const slot = useDockSlot();
  const place = slot?.place ?? "floating";
  return createPortal(<Dock key={place} place={place} />, slot?.element ?? document.body);
}
