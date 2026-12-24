import { useLayoutEffect, useState, type CSSProperties, type FormEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { CornerDownLeft, Square, X } from "lucide-react";
import { ANALYTICS_MASK_CLASS } from "@/lib/analytics/privacy";
import { PERSONAS } from "../contract";
import { useCommandPreferences } from "../preferences";
import { useSpoken } from "./use-spoken";
import { getVoice, useVoice, useVoiceStatus } from "./voice-store";

const EDGE = 12;
const GAP = 8;
const WIDEST = 440;
const NOBODY: readonly { agentId: string; agentName: string }[] = [];

/** The field in the top bar of every page: type to the assistant, as on the command screen. */
export function BarAsk() {
  const { name } = PERSONAS[useCommandPreferences().persona];
  const started = useVoice((voice) => voice !== null);
  const failed = useVoiceStatus() === "failed";
  const busy = useVoice((voice) => voice?.phase === "thinking" || voice?.phase === "speaking");
  const stopping = useVoice((voice) => voice?.stopping ?? false);
  // Work nobody waits for any more can be stopped from every page, as on the command screen.
  const working = useVoice((voice) => voice?.background ?? NOBODY);
  const [text, setText] = useState("");
  const request = text.trim();

  const send = (event: FormEvent) => {
    event.preventDefault();
    const voice = getVoice();
    if (!voice || !request) return;
    voice.submit(request);
    setText("");
  };

  return (
    <form className="cmd-barask" onSubmit={send}>
      <input
        type="text"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          // While the assistant is busy, Esc is for that.
          if (event.key === "Escape" && text && (getVoice()?.phase ?? "idle") === "idle") {
            event.preventDefault();
            setText("");
          }
        }}
        placeholder={started ? `Ask ${name}, or type a command` : failed ? `${name} could not start` : `${name} is starting…`}
        aria-label={`Message to ${name}`}
        autoComplete="off"
        enterKeyHint="send"
      />
      {stopping && !request ? (
        <button type="button" className="cmd-barask__go" disabled><span>Stopping…</span></button>
      ) : busy && !request ? (
        <button type="button" className="cmd-barask__go" onClick={() => getVoice()?.interrupt()}><Square aria-hidden="true" /> <span>Stop</span></button>
      ) : working.length > 0 && !request ? (
        <button
          type="button"
          className="cmd-barask__go"
          title={working.length === 1 ? `${working[0]!.agentName} is still working` : `${working.length} agents are still working`}
          onClick={() => getVoice()?.stopWork()}
        >
          <Square aria-hidden="true" /> <span>{working.length === 1 ? `Stop ${working[0]!.agentName}` : "Stop all"}</span>
        </button>
      ) : (
        <button type="submit" className="cmd-barask__go" disabled={!started || !request} aria-label="Send"><CornerDownLeft aria-hidden="true" /></button>
      )}
    </form>
  );
}

/** What you say and what comes back, right under the bar, for as long as it matters. */
export function BarAnswer({ anchor }: { anchor: RefObject<HTMLElement | null> }) {
  const { name } = PERSONAS[useCommandPreferences().persona];
  const heard = useSpoken();
  const stopping = useVoice((voice) => voice?.stopping ?? false);
  const [closed, setClosed] = useState<string>();
  const [place, setPlace] = useState<CSSProperties>();
  const spoken = heard?.turn && heard.turn === closed ? null : heard;
  const visible = spoken !== null;

  useLayoutEffect(() => {
    if (!visible) return;
    const measure = () => {
      const box = anchor.current?.getBoundingClientRect();
      if (!box) return;
      const room = window.innerWidth - 2 * EDGE;
      const left = Math.max(EDGE, Math.min(box.left, window.innerWidth - EDGE - Math.min(WIDEST, room)));
      setPlace({ top: box.bottom + GAP, left });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [visible, anchor]);

  return createPortal(
    <div className={ANALYTICS_MASK_CLASS} role="status">
      {spoken && place ? (
        <div className="cmd-said" data-who={spoken.who} data-phase={spoken.phase} style={place}>
          <p className="cmd-said__who">
            <b>{spoken.who === "operator" ? "You" : name}</b>
            {spoken.phase === "said" ? (
              <button type="button" aria-label="Close" onClick={() => setClosed(spoken.turn)}><X aria-hidden="true" /></button>
            ) : spoken.phase !== "listening" && !stopping ? (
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
