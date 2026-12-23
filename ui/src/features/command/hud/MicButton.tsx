import { useEffect, useRef } from "react";
import { Mic, MicOff } from "lucide-react";
import { usePrefersReducedMotion } from "@/hooks/usePrefersReducedMotion";
import { Link } from "@/lib/router";
import { cn } from "@/lib/utils";
import { useTalkPress } from "./talk";
import { getVoiceLevels, useVoice, useVoiceStatus } from "./voice-store";

/** Follows the loudness without React: one transform a frame, and only while somebody talks. */
function Level({ source }: { source: "mic" | "voice" | null }) {
  const ring = useRef<HTMLElement>(null);
  const reducedMotion = usePrefersReducedMotion();
  useEffect(() => {
    const element = ring.current;
    if (!source || !element) return;
    let frame = 0;
    let level = 0;
    const draw = () => {
      const heard = getVoiceLevels()[source];
      // Up at once, down slowly: speech stays visible between syllables.
      level = Math.max(heard, level * 0.9);
      if (!reducedMotion) element.style.transform = `scale(${1 + level * 0.22})`;
      element.style.opacity = String(0.3 + level * 0.7);
      frame = requestAnimationFrame(draw);
    };
    draw();
    return () => {
      cancelAnimationFrame(frame);
      element.style.transform = "";
      element.style.opacity = "";
    };
  }, [source, reducedMotion]);
  return <i ref={ring} className="cmd-mic__level" aria-hidden="true" />;
}

/**
 * Hold to talk, or click to start and click again to send. While speech cannot
 * be used yet it leads to the page that explains why.
 */
export function MicButton({ settings, className }: { settings: string; className?: string }) {
  const status = useVoiceStatus();
  const phase = useVoice((voice) => voice?.phase ?? "idle");
  const progress = useVoice((voice) => voice?.installProgress ?? null);
  const { ownsClick, ...press } = useTalkPress();

  if (status !== "ready" && status !== "starting") {
    const label = status === "installing" ? "Speech is being installed. Open voice settings" : status === "failed" ? "Speech could not start. Open voice settings" : "Set up voice";
    return (
      <Link to={settings} className={cn("cmd-mic", className)} data-off aria-label={label} title={label}>
        {status === "installing" ? (
          <svg className="cmd-mic__progress" viewBox="0 0 100 100" aria-hidden="true">
            <circle cx="50" cy="50" r="48.5" pathLength="1" strokeDasharray={`${progress ?? 0} 1`} />
          </svg>
        ) : null}
        <span className="cmd-mic__face"><MicOff aria-hidden="true" /></span>
      </Link>
    );
  }

  const listening = phase === "listening";
  return (
    <button
      type="button"
      className={cn("cmd-mic", className)}
      data-phase={phase}
      disabled={status === "starting"}
      aria-pressed={listening}
      aria-label={listening ? "Listening. Press to send" : "Talk"}
      title={status === "starting" ? "Speech is starting" : "Hold to talk, or click to start and click again to send"}
      onClick={ownsClick}
      {...press}
    >
      <Level source={listening ? "mic" : phase === "speaking" ? "voice" : null} />
      <span className="cmd-mic__face"><Mic aria-hidden="true" /></span>
    </button>
  );
}
