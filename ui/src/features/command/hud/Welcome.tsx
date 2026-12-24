import { ONBOARDING_STEP_LABELS } from "@/components/onboarding/Stepper";
import { Link } from "@/lib/router";
import { PERSONAS } from "../contract";
import { useCommandPreferences } from "../preferences";
import { Panel } from "./Panel";
import { useVoiceStatus } from "./voice-store";

/** What each step of the existing setup asks for, in its own order. */
const STEP_NOTES = [
  "The team your agents belong to.",
  "Give it a name and a job.",
  "The AI account it thinks with.",
  "Check the details, then it starts.",
];

export function greeting(now = new Date()) {
  const hour = now.getHours();
  return hour >= 5 && hour < 12 ? "Good morning." : hour >= 12 && hour < 18 ? "Good afternoon." : "Good evening.";
}

/** What setup will ask for, before there is a company to show. */
export function SetupPanel() {
  return (
    <Panel id="setup" title="Setup" side="left" order={0}>
      <ol className="cmd-steps">
        {ONBOARDING_STEP_LABELS.map((label, index) => (
          <li key={label}>
            <span>{label}</span>
            <span className="cmd-steps__note">{STEP_NOTES[index]}</span>
          </li>
        ))}
      </ol>
    </Panel>
  );
}

export function AssistantPanel({ settings }: { settings: string }) {
  const status = useVoiceStatus();
  const { name, call } = PERSONAS[useCommandPreferences().persona];
  return (
    <Panel id="assistant" title="Your assistant" side="right" order={0}>
      <p className="cmd-voice-note">
        {name} answers you about all your organizations, also before the first one exists.{" "}
        {status === "ready" ? <>Speech is ready. Hold the microphone and talk to {name}, or turn on hands-free and say “{call}”.</>
          : status === "unsupported" ? `Speech works in the WispOS desktop app. Here you can type to ${name}.`
            : status === "starting" ? "Speech is starting."
              : status === "failed" ? `${name} could not start. Reload WispOS to try again.`
                : "Speech runs on this computer and has to be installed once. Your voice never leaves it."}
      </p>
      <p className="cmd-voice-note">Choose between Wisp and Ultron, and set up voice, in <Link to={settings}>Interface &amp; voice</Link>.</p>
    </Panel>
  );
}
