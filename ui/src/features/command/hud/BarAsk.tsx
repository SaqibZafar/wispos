import { useLayoutEffect, useState, type CSSProperties, type FormEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { CornerDownLeft, Square } from "lucide-react";
import { ANALYTICS_MASK_CLASS } from "@/lib/analytics/privacy";
import { PERSONAS } from "../contract";
import { useCommandPreferences } from "../preferences";
import { Announcer, ExchangeView } from "./Exchange";
import { useExchange } from "./use-spoken";
import { getVoice, useUnattendedWork, useVoice, useVoiceStatus } from "./voice-store";

const EDGE = 12;
const GAP = 8;
const WIDEST = 560;

/** The field in the top bar of every page: type to the assistant, as on the command screen. */
export function BarAsk() {
  const { name } = PERSONAS[useCommandPreferences().persona];
  const started = useVoice((voice) => voice !== null);
  const failed = useVoiceStatus() === "failed";
  const busy = useVoice((voice) => voice?.phase === "thinking" || voice?.phase === "speaking");
  const stopping = useVoice((voice) => voice?.stopping ?? false);
  // Work nobody waits for any more can be stopped from every page, as on the command screen.
  const working = useUnattendedWork();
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
        id="command-bar-message"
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
      ) : working && !request ? (
        <button type="button" className="cmd-barask__go" title="Still working on your request" onClick={() => getVoice()?.stopWork()}>
          <Square aria-hidden="true" /> <span>Stop</span>
        </button>
      ) : (
        <button type="submit" className="cmd-barask__go" disabled={!started || !request} aria-label="Send"><CornerDownLeft aria-hidden="true" /></button>
      )}
    </form>
  );
}

/** What you say and what comes back, right under the bar, as on the command screen. */
export function BarAnswer({ anchor, conversation }: { anchor: RefObject<HTMLElement | null>; conversation: string }) {
  const exchange = useExchange();
  const [place, setPlace] = useState<CSSProperties>();
  const visible = exchange !== null;

  useLayoutEffect(() => {
    if (!visible) return;
    const measure = () => {
      const box = anchor.current?.getBoundingClientRect();
      if (!box) return;
      const room = window.innerWidth - 2 * EDGE;
      const left = Math.max(EDGE, Math.min(box.left, window.innerWidth - EDGE - Math.min(WIDEST, room)));
      // Never past the bottom edge: what waits for the operator's word scrolls inside, and its answers stay in view.
      setPlace({ top: box.bottom + GAP, left, maxHeight: window.innerHeight - box.bottom - GAP - EDGE });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [visible, anchor]);

  return createPortal(
    <div className={ANALYTICS_MASK_CLASS}>
      {exchange && place ? (
        <div className="cmd-said" style={place}>
          <ExchangeView exchange={exchange} place="bar" conversation={conversation} />
        </div>
      ) : null}
      <Announcer answer={exchange?.answer ?? null} />
    </div>,
    document.body,
  );
}
