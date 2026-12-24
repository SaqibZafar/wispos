import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import type { CommanderConfirmation } from "@paperclipai/shared";
import { markdownToPlainText } from "@/lib/markdown-plain-text";
import { Link } from "@/lib/router";
import type { VoiceTurn } from "../contract";
import { closeExchange, lookAtExchange, useAnnouncement, type Exchange } from "./use-spoken";
import { getVoice, useVoice } from "./voice-store";

const MarkdownBody = lazy(() => import("@/components/MarkdownBody").then((module) => ({ default: module.MarkdownBody })));

/** Long or structured answers are read rather than glanced at: normal size, with their Markdown. */
export const isLong = (text: string) => markdownToPlainText(text).length > 220 || /(^|\n)\s*([-*+] |\d+\. |#|\||```)/.test(text);

/** Follows the text while it is written, unless the operator scrolled up to read. */
function Reading({ live, children }: { live: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const following = useRef(live);
  following.current = live;
  const toEnd = useRef(() => {
    const element = box.current;
    if (element && following.current && follow.current) element.scrollTop = element.scrollHeight;
  }).current;
  useLayoutEffect(toEnd);
  // The Markdown arrives after the plain text it replaces, with another height.
  useEffect(() => {
    const content = box.current?.firstElementChild;
    if (!content || typeof ResizeObserver === "undefined") return;
    const resize = new ResizeObserver(toEnd);
    resize.observe(content);
    return () => resize.disconnect();
  }, [toEnd]);
  return (
    <div
      ref={box}
      className="cmd-exchange__reading"
      // Scrolls with the keyboard too.
      tabIndex={0}
      aria-label="Answer"
      onScroll={(event) => {
        const element = event.currentTarget;
        follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
      }}
    >
      <div>{children}</div>
    </div>
  );
}

function Answer({ turn }: { turn: VoiceTurn }) {
  const plain = markdownToPlainText(turn.text);
  if (!isLong(turn.text)) return <p className="cmd-exchange__line">{plain || "…"}</p>;
  return (
    <Reading live={turn.live}>
      <Suspense fallback={<p>{plain}</p>}><MarkdownBody>{turn.text}</MarkdownBody></Suspense>
    </Reading>
  );
}

/** One answer for all of them. The buttons never take the focus by themselves, so a held space bar talks instead of pressing them. */
function Confirmations({ items }: { items: readonly CommanderConfirmation[] }) {
  const [sent, setSent] = useState(false);
  const dangerous = items.some((item) => item.dangerous);
  const decide = (agreed: boolean) => {
    setSent(true);
    getVoice()?.decide(agreed);
  };
  return (
    <div className="cmd-confirm" role="group" aria-label="Waiting for your word">
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <p className="cmd-confirm__action">{item.action}</p>
            {item.detail ? <p className="cmd-confirm__detail">{item.detail}</p> : null}
            {item.dangerous ? <p className="cmd-confirm__danger">This cannot be undone.</p> : null}
          </li>
        ))}
      </ul>
      <div className="cmd-confirm__answers">
        <button type="button" className="cmd-button" disabled={sent} onClick={() => decide(false)}>No</button>
        <button type="button" className="cmd-button" data-operator={dangerous ? undefined : ""} data-danger={dangerous ? "" : undefined} disabled={sent} onClick={() => decide(true)}>
          Yes, do it
        </button>
      </div>
    </div>
  );
}

/** The close button goes with what it closes; the focus goes to the field the next question is typed in, not to the start of the page. */
function close(place: "screen" | "bar") {
  document.getElementById(place === "bar" ? "command-bar-message" : "command-message")?.focus({ preventScroll: true });
  closeExchange();
}

const WAITING = { listening: "Listening…", thinking: "One moment…" };

/**
 * What is said, without a frame: the operator's words small, the answer below,
 * what the commander is doing, and what waits for the operator's word.
 */
export function ExchangeView({ exchange, place, conversation }: { exchange: Exchange; place: "screen" | "bar"; conversation: string }) {
  const { asked, answer, phase, activity, confirmations, words } = exchange;
  const pointer = useRef(false);
  const focus = useRef(false);
  const look = () => lookAtExchange(pointer.current || focus.current);
  useEffect(() => () => lookAtExchange(false), []);

  return (
    <div
      className="cmd-exchange"
      data-place={place}
      data-phase={phase}
      data-long={(answer && isLong(answer.text)) || undefined}
      onPointerEnter={() => { pointer.current = true; look(); }}
      onPointerLeave={() => { pointer.current = false; look(); }}
      onFocus={() => { focus.current = true; look(); }}
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        focus.current = false;
        look();
      }}
    >
      {words ? (
        <>
          {asked ? <p className="cmd-exchange__asked">{asked}</p> : null}
          {answer ? <Answer turn={answer} />
            : (phase === "listening" && !asked) || (phase === "thinking" && !activity) ? <p className="cmd-exchange__wait">{WAITING[phase]}</p> : null}
          {activity ? <p className="cmd-exchange__activity">{activity}</p> : null}
        </>
      ) : null}
      {confirmations.length > 0 ? <Confirmations key={confirmations.map((item) => item.id).join()} items={confirmations} /> : null}
      {words && phase === "said" ? (
        <p className="cmd-exchange__foot">
          <Link to={`${conversation}#conversation`}>Earlier conversation</Link>
          <button type="button" aria-label="Close" title="Close (Esc)" onClick={() => close(place)}><X aria-hidden="true" /></button>
        </p>
      ) : null}
    </div>
  );
}

/** A screen reader hears the finished answer once, politely, not every word while it is written. */
export function Announcer({ answer }: { answer: VoiceTurn | null }) {
  return <p className="sr-only" role="status" aria-live="polite">{useAnnouncement(answer)}</p>;
}

/** Each one is a question for the commander of every organization; none of them changes anything. */
const SUGGESTIONS = ["What needs me today?", "How is every organization doing?", "Which agents are stuck?", "What got done today?"];

/** Quiet examples under the core while nothing has been said in this window; first the way on for an organization that is `stopped`. */
export function Suggestions({ stopped }: { stopped: string | null }) {
  const fresh = useVoice((voice) => voice !== null && voice.turns.length === 0);
  if (!fresh) return null;
  return (
    <ul className="cmd-suggestions" aria-label="Things to ask">
      {[...(stopped ? [`Let ${stopped} work again`] : []), ...SUGGESTIONS].map((text) => <li key={text}><button type="button" onClick={() => getVoice()?.submit(text)}>{text}</button></li>)}
    </ul>
  );
}
