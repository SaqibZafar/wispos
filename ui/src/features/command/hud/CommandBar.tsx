import { useState, type FormEvent, type ReactNode } from "react";
import { CornerDownLeft, Square } from "lucide-react";
import { Link } from "@/lib/router";
import { PERSONAS } from "../contract";
import { useCommandPreferences } from "../preferences";
import { MicButton } from "./MicButton";
import { getVoice, useVoice, useVoiceStatus } from "./voice-store";

const NOBODY: readonly { agentId: string; agentName: string }[] = [];

/** Who still works on a request that nobody waits for any more, and the way to stop it. */
function Working() {
  const background = useVoice((voice) => voice?.background ?? NOBODY);
  const [only] = background;
  if (!only) return null;
  const who = background.length === 1 ? only.agentName : `${background.length} agents`;
  return (
    <span role="status">
      <b>{who}</b> {background.length === 1 ? "is" : "are"} still working{" "}
      <button type="button" onClick={() => getVoice()?.stopWork()}>{background.length === 1 ? `Stop ${only.agentName}` : "Stop all"}</button>
    </span>
  );
}

/** One line under the bar: how to talk, or what keeps speech from working. */
function Hint({ settings, hasAgents }: { settings: string; hasAgents: boolean }) {
  const status = useVoiceStatus();
  const detail = useVoice((voice) => voice?.detail ?? null);
  const progress = useVoice((voice) => voice?.installProgress ?? null);
  const agentName = useVoice((voice) => voice?.agentName ?? null);
  const started = useVoice((voice) => voice !== null);
  const working = useVoice((voice) => (voice?.background.length ?? 0) > 0);
  const { name } = PERSONAS[useCommandPreferences().persona];
  const problem = status === "failed" || status === "error" || (status === "ready" && detail !== null);

  const speech: ReactNode = (() => {
    switch (status) {
      case "failed": return <>{name} could not start. <button type="button" onClick={() => window.location.reload()}>Reload WispOS</button></>;
      case "starting": return "Speech is starting…";
      // Ready, and still something is wrong: a blocked microphone, for example.
      case "ready": return detail ? <>{detail} <Link to={settings}>Open voice settings</Link></> : <><span className="cmd-hint__keys"><kbd>Space</kbd> hold to talk</span><span className="cmd-hint__keys"><kbd>Esc</kbd> stop</span></>;
      case "unsupported": return <>Speech works in the WispOS desktop app. Typed commands work here. <Link to={settings}>About voice</Link></>;
      case "needs-install": return <>Speech is not installed yet. <Link to={settings}>Set up voice</Link></>;
      case "installing": return <>Installing speech{progress === null ? "…" : <>, <span className="cmd-figure">{Math.round(progress * 100)}%</span></>}</>;
      case "error": return <>{detail ?? "Speech is not working."} <Link to={settings}>Open voice settings</Link></>;
    }
  })();

  return (
    <div className="cmd-hint">
      <span className="cmd-hint__speech" data-problem={problem || undefined}>{speech}</span>
      {working ? <Working /> : problem ? null : agentName ? <span>{name} passes requests to <b>{agentName}</b></span>
        : hasAgents && started ? <Link to="/agents/all">Choose a primary agent to answer requests</Link>
          : null}
    </div>
  );
}

export function CommandBar({ settings, hasAgents }: { settings: string; hasAgents: boolean }) {
  const { name } = PERSONAS[useCommandPreferences().persona];
  const started = useVoice((voice) => voice !== null);
  const failed = useVoiceStatus() === "failed";
  const busy = useVoice((voice) => voice?.phase === "thinking" || voice?.phase === "speaking");
  const stopping = useVoice((voice) => voice?.stopping ?? false);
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
    <div className="cmd-bar">
      <MicButton settings={settings} />
      <form className="cmd-ask" onSubmit={send}>
        <input
          id="command-message"
          type="text"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            // Esc clears the text first, unless something is being said: then it is Stop at once.
            if (event.key === "Escape" && text && getVoice()?.phase !== "speaking") {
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
          <button type="button" className="cmd-ask__go" disabled><Square aria-hidden="true" /> <span>Stopping…</span></button>
        ) : busy && !request ? (
          <button type="button" className="cmd-ask__go" onClick={() => getVoice()?.interrupt()}><Square aria-hidden="true" /> <span>Stop</span></button>
        ) : (
          <button type="submit" className="cmd-ask__go" disabled={!started || !request}><CornerDownLeft aria-hidden="true" /> <span>Send</span></button>
        )}
      </form>
      <Hint settings={settings} hasAgents={hasAgents} />
    </div>
  );
}
