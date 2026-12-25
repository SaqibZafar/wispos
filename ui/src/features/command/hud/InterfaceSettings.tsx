import "./hud.css";
import { useCallback, useEffect, useId, useState } from "react";
import { Aperture, ArrowLeft, AudioLines, Mic, PanelsTopLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RadioCardGroup } from "@/components/ui/radio-card";
import { NativeSelect } from "@/components/ui/select";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { useBreadcrumbs } from "@/context/BreadcrumbContext";
import { useCompany } from "@/context/CompanyContext";
import { Link, Navigate } from "@/lib/router";
import { commanderPath } from "../commander/path";
import { PERSONAS, type CoreQuality } from "../contract";
import { updateCommandPreferences, useCommandPreferences, type InterfaceMode } from "../preferences";
import { FullScreenSetting } from "./FullScreenSetting";
import { INTERFACE_SHORTCUT, setInterfaceMode } from "./interface-switch";
import { PersonaPicker } from "./PersonaPicker";
import { Setting } from "./Setting";
import { TopBar } from "./TopBar";
import { getVoice, useVoice, useVoiceDemand, useVoiceStatus, type VoiceStatus } from "./voice-store";

const STATUS: Record<VoiceStatus, string> = {
  unsupported: "Not available in a browser",
  "needs-install": "Not installed",
  installing: "Installing",
  starting: "Starting",
  ready: "Ready",
  error: "Not working",
  failed: "Not working",
};
const EXPLANATION: Record<VoiceStatus, string> = {
  unsupported: "Voice needs the WispOS desktop app. In this browser you can type the same commands on the command screen; everything else works as usual.",
  "needs-install": "The speech models are downloaded once and then run on this computer, without the internet.",
  installing: "You can leave this page. The download continues while WispOS is open.",
  starting: "The speech engine is loading. This takes a moment after WispOS starts.",
  ready: "Speech is recognized and spoken on this computer. Nothing is sent to a speech service.",
  error: "Typed commands still work.",
  failed: "The assistant could not start, so typed commands do not work either. Reload WispOS to try again.",
};

const after = (value: number | null, what: string) => value === null ? "Not measured yet" : `${what} after ${Math.round(value)} ms`;

/** What the speech engine is doing, what it runs on, and the one button that moves it forward. */
function Engine() {
  const status = useVoiceStatus();
  const detail = useVoice((voice) => voice?.detail ?? null);
  const progress = useVoice((voice) => voice?.installProgress ?? null);
  const stats = useVoice((voice) => voice?.stats ?? null);
  const percent = progress === null ? null : Math.round(progress * 100);

  return (
    <Setting
      title="Speech engine"
      note={EXPLANATION[status]}
      control={status === "needs-install" || status === "error" ? (
        <Button size="sm" className="shrink-0" onClick={() => getVoice()?.install()}>{status === "error" ? "Repair" : "Install"}</Button>
      ) : status === "failed" ? (
        <Button size="sm" className="shrink-0" onClick={() => window.location.reload()}>Reload WispOS</Button>
      ) : null}
    >
      <dl className="cmd-engine rounded-md" data-status={status}>
        <div>
          <dt>Status</dt>
          <dd role="status">{STATUS[status]}{status === "installing" && percent !== null ? `, ${percent}%` : null}</dd>
        </div>
        {status === "ready" && stats ? (
          <>
            <div><dt>Listens on</dt><dd>{stats.sttDevice ?? "Unknown"}</dd><dd className="cmd-engine__time">{after(stats.sttMs, "Text")}</dd></div>
            <div><dt>Speaks on</dt><dd>{stats.ttsDevice ?? "Unknown"}</dd><dd className="cmd-engine__time">{after(stats.firstAudioMs, "First sound")}</dd></div>
          </>
        ) : null}
        {detail ? <div data-problem={status === "ready" || status === "error" || undefined}><dt>{status === "installing" || status === "starting" ? "Now" : status === "needs-install" ? "Size" : "Problem"}</dt><dd>{detail}</dd></div> : null}
      </dl>
      {status === "installing" ? (
        <div className="cmd-progress" role="progressbar" aria-label="Installing speech" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}>
          <i style={{ transform: `scaleX(${progress ?? 0})` }} />
        </div>
      ) : null}
    </Setting>
  );
}

/** Names are only readable once the page may use the microphone. */
function useMicrophones() {
  const [devices, setDevices] = useState<MediaDeviceInfo[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const media = typeof navigator === "undefined" ? undefined : navigator.mediaDevices;
  const read = useCallback(async () => {
    const all = await media?.enumerateDevices().catch(() => []);
    setDevices((all ?? []).filter(({ kind, deviceId }) => kind === "audioinput" && deviceId !== "default" && deviceId !== "communications"));
  }, [media]);

  useEffect(() => {
    void read();
    const refresh = () => void read();
    media?.addEventListener?.("devicechange", refresh);
    return () => media?.removeEventListener?.("devicechange", refresh);
  }, [media, read]);

  const allow = async () => {
    setProblem(null);
    try {
      const stream = await media!.getUserMedia({ audio: true });
      for (const track of stream.getTracks()) track.stop();
      await read();
    } catch (error) {
      setProblem(error instanceof DOMException && error.name === "NotFoundError"
        ? "No microphone was found. Connect one and try again."
        : "The microphone is blocked. Allow it for WispOS in your system or browser settings, then try again.");
    }
  };
  return { devices, problem, allow: media ? allow : null, named: devices?.some(({ label }) => label !== "") ?? false };
}

function Microphone() {
  const { microphoneId } = useCommandPreferences();
  const { devices, problem, allow, named } = useMicrophones();
  const missing = microphoneId !== null && devices !== null && named && !devices.some(({ deviceId }) => deviceId === microphoneId);
  return (
    <Setting
      title="Microphone"
      note={missing ? "The microphone you chose is not connected. The system default is used until it is back." : "The one WispOS listens to while you hold the button."}
    >
      <div className="flex flex-wrap items-center gap-2">
        {named ? (
          <NativeSelect
            className="w-80 max-w-full"
            aria-label="Microphone"
            value={microphoneId ?? ""}
            onChange={(event) => updateCommandPreferences({ microphoneId: event.target.value || null })}
          >
            <option value="">System default</option>
            {devices?.map(({ deviceId, label }) => <option key={deviceId} value={deviceId}>{label}</option>)}
            {missing ? <option value={microphoneId}>Not connected</option> : null}
          </NativeSelect>
        ) : (
          <Button variant="outline" size="sm" disabled={!allow || devices === null} onClick={() => void allow?.()}><Mic aria-hidden="true" /> Choose a microphone</Button>
        )}
      </div>
      {problem ? <p role="alert" className="text-sm text-destructive">{problem}</p> : null}
    </Setting>
  );
}

function Slider({ title, note, value, min, max, step, text, onChange }: {
  title: string; note: string; value: number; min: number; max: number; step: number; text: string; onChange: (value: number) => void;
}) {
  const id = useId();
  return (
    <section className="space-y-3">
      <div className="space-y-1">
        <h2 className="text-sm font-semibold"><label htmlFor={id}>{title}</label></h2>
        <p className="text-sm text-muted-foreground">{note}</p>
      </div>
      <div className="flex items-center gap-4">
        <input
          id={id}
          type="range"
          className="cmd-slider"
          min={min}
          max={max}
          step={step}
          value={value}
          aria-valuetext={text}
          onChange={(event) => onChange(Number(event.target.value))}
        />
        <output htmlFor={id} className="w-14 font-mono text-sm tabular-nums">{text}</output>
      </div>
    </section>
  );
}

const QUALITIES: { value: CoreQuality; title: string; description: string }[] = [
  { value: "auto", title: "Automatic", description: "Follows what your graphics card can keep up with." },
  { value: "high", title: "High", description: "Full detail and glow." },
  { value: "balanced", title: "Balanced", description: "Less glow, fewer particles." },
  { value: "low", title: "Low", description: "Saves the most power." },
];

export function InterfaceSettings({ standalone = false }: { standalone?: boolean }) {
  const { interfaceMode, persona, speakReplies, handsFree, volume, speechRate, quality } = useCommandPreferences();
  const status = useVoiceStatus();
  const { companies, loading } = useCompany();
  const { setBreadcrumbs } = useBreadcrumbs();
  const { name, call } = PERSONAS[persona];
  useVoiceDemand();
  useEffect(() => {
    setBreadcrumbs(standalone ? [{ label: "Interface & voice" }] : [{ label: "Settings", href: "/company/settings" }, { label: "Interface & voice" }]);
  }, [setBreadcrumbs, standalone]);

  // With an organization the same page lives in its settings, with navigation around it.
  if (standalone && !loading && companies.length > 0) return <Navigate to="/company/settings/interface" replace />;

  const page = (
    <div className="max-w-4xl space-y-9">
      <div className="space-y-2">
        {standalone ? <Link to="/" className="mb-6 flex w-fit items-center gap-2 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" aria-hidden="true" /> Back</Link> : null}
        <div className="flex items-center gap-2">
          <AudioLines className="size-5 text-muted-foreground" aria-hidden="true" />
          <h1 className="text-lg font-semibold">Interface &amp; voice</h1>
        </div>
        <p className="text-sm text-muted-foreground">How WispOS looks and sounds on this computer. Other people and other computers keep their own choice.</p>
      </div>

      <Setting
        title="Interface"
        note={<>Switch at any time with {INTERFACE_SHORTCUT}. You stay on the same page. The WispOS desktop app always starts in the command view; classic lasts as long as its window is open.</>}
      >
        <RadioCardGroup
          ariaLabel="Interface"
          className="sm:grid-cols-2"
          value={interfaceMode}
          onValueChange={(value) => setInterfaceMode(value as InterfaceMode)}
          options={[
            { value: "command", title: "Command", description: "The core, live panels and voice.", icon: <Aperture className="size-4" /> },
            { value: "classic", title: "Classic", description: "The original interface, unchanged.", icon: <PanelsTopLeft className="size-4" /> },
          ]}
        />
      </Setting>
      <FullScreenSetting />

      <Setting
        title="Assistant"
        note={<>This is the one place to choose between Wisp and Ultron: the look, the voice and the name you call. Their souls and shared instructions are on <Link to={commanderPath(!standalone)} className="text-foreground underline underline-offset-4">your assistant’s own page</Link>.</>}
      >
        <div className="cmd-picker-wide"><PersonaPicker /></div>
      </Setting>

      <Engine />

      <Setting
        title="Speak replies"
        note={`${name} reads answers aloud. When this is off they only appear as text.`}
        control={<ToggleSwitch aria-label="Speak replies" checked={speakReplies} onCheckedChange={(checked) => updateCommandPreferences({ speakReplies: checked })} />}
      />
      <Setting
        title="Hands-free"
        note={<>Say “{call}” and speak, without holding anything. For a few seconds after a spoken answer you can go on without the name; {name} then asks before it changes anything. While this is on, the microphone stays open as long as the WispOS window is open in the command view. The sound never leaves this computer. What you say to {name}, or in those few seconds, goes to Claude or Codex as text, like a typed question.</>}
        control={<ToggleSwitch aria-label="Hands-free" checked={handsFree} disabled={status === "unsupported"} onCheckedChange={(checked) => updateCommandPreferences({ handsFree: checked })} />}
      />
      <Microphone />
      <Slider title="Volume" note="Of the assistant only. Other sounds are not changed." value={volume} min={0} max={1} step={0.05} text={`${Math.round(volume * 100)}%`} onChange={(next) => updateCommandPreferences({ volume: next })} />
      <Slider title="Speaking rate" note="1.0 is the natural pace of the voice." value={speechRate} min={0.7} max={1.4} step={0.05} text={`${speechRate.toFixed(2)}×`} onChange={(next) => updateCommandPreferences({ speechRate: Math.round(next * 100) / 100 })} />

      <Setting title="Graphics" note="Detail of the core on the command screen. The classic interface does not draw it.">
        <RadioCardGroup ariaLabel="Graphics" className="sm:grid-cols-2" value={quality} onValueChange={(value) => updateCommandPreferences({ quality: value as CoreQuality })} options={QUALITIES} />
      </Setting>
    </div>
  );

  if (!standalone) return page;
  // Without an organization there is no shell around this page, so the command view brings its own bar.
  return (
    <div className="flex h-dvh flex-col bg-background text-foreground">
      {interfaceMode === "command" ? <TopBar company={null} place="page" /> : null}
      <main className="min-h-0 flex-1 overflow-y-auto"><div className="mx-auto max-w-4xl px-6 py-10">{page}</div></main>
    </div>
  );
}
