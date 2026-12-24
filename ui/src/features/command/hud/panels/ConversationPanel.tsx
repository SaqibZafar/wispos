import { lazy, Suspense } from "react";
import { markdownToPlainText } from "@/lib/markdown-plain-text";
import { PERSONAS, type VoiceTurn } from "../../contract";
import { useCommandPreferences } from "../../preferences";
import { Empty, Panel } from "../Panel";
import { getVoice, useVoice, useVoiceStatus } from "../voice-store";

const MarkdownBody = lazy(() => import("@/components/MarkdownBody").then((module) => ({ default: module.MarkdownBody })));

const NO_TURNS: readonly VoiceTurn[] = [];
const TIME = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
/** Each one is a command the assistant answers by itself, so it works at once. */
const EXAMPLES = ["Give me a status report", "What needs me?", "Open the tasks page", "Open the menu"];

function Turn({ turn, assistant }: { turn: VoiceTurn; assistant: string }) {
  const plain = turn.role === "assistant" ? markdownToPlainText(turn.text) : turn.text;
  return (
    <li className="cmd-turn" data-role={turn.role} aria-busy={turn.live || undefined}>
      <p className="cmd-turn__head">
        <b>{turn.role === "operator" ? "You" : assistant}</b>
        <time className="cmd-figure" dateTime={new Date(turn.at).toISOString()}>{TIME.format(turn.at)}</time>
      </p>
      {turn.role === "assistant" && !turn.live ? (
        <Suspense fallback={<p>{plain}</p>}><MarkdownBody>{turn.text}</MarkdownBody></Suspense>
      ) : <p>{plain || "…"}</p>}
    </li>
  );
}

export function ConversationPanel() {
  const turns = useVoice((voice) => voice?.turns ?? NO_TURNS);
  const started = useVoice((voice) => voice !== null);
  const failed = useVoiceStatus() === "failed";
  const { name } = PERSONAS[useCommandPreferences().persona];
  const last = turns[turns.length - 1];

  return (
    <Panel
      id="conversation"
      title="Conversation"
      side="right"
      order={1}
      to="/chats"
      linkLabel="Open your chats"
      news={last?.id ?? "none"}
      empty={last ? undefined : failed ? <Empty title={`${name} could not start`}>Reload WispOS to talk or type to it again.</Empty> : (
        <Empty
          title={`${name} is ready when you are`}
          action={(
            <ul className="cmd-examples" aria-label="Things to try">
              {EXAMPLES.map((text) => (
                <li key={text}>
                  <button type="button" disabled={!started} onClick={() => getVoice()?.submit(text)}>{text}</button>
                </li>
              ))}
            </ul>
          )}
        >
          What you say and what comes back is written down here. Try one of these:
        </Empty>
      )}
    >
      <div role="log" aria-label="Conversation">
        <ol className="cmd-turns">{turns.map((turn) => <Turn key={turn.id} turn={turn} assistant={name} />)}</ol>
      </div>
    </Panel>
  );
}
