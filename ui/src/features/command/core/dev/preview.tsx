import { StrictMode, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import type { CoreAgent, CoreLevels, CoreQuality, CoreState, PersonaId } from "../../contract";
import { CommandCore, type CoreBench } from "../CommandCore";
import type { CoreDebug, CoreStats } from "../protocol";
import "./preview.css";

/**
 * Standalone bench for the core. From `ui/`: `npx vite --port 5191`, then open
 * /src/features/command/core/dev/preview.html. Query parameters set the
 * starting values, and `chrome=0` hides the controls for screenshots.
 */

const PERSONAS: PersonaId[] = ["jarvis", "ultron"];
const STATES: CoreState[] = ["offline", "idle", "listening", "thinking", "working", "speaking", "alert"];
const QUALITIES: CoreQuality[] = ["auto", "high", "balanced", "low"];
const NAMES = [
  "Ada", "Release Manager", "Backend Engineer", "QA Lead", "Finance Controller", "Growth", "Support Triage", "Data Pipeline",
  "Chief of Staff", "Designer", "Security Auditor", "Docs Writer", "Payroll", "SEO Analyst", "Recruiter", "Site Reliability",
];

const query = new URLSearchParams(window.location.search);
const pick = <T extends string>(key: string, options: readonly T[], fallback: NoInfer<T>): T =>
  options.includes(query.get(key) as T) ? (query.get(key) as T) : fallback;

/** Something like speech: syllables inside phrases, with breaths between them. */
function fakeSpeech(t: number) {
  const phrase = Math.max(0, Math.sin(t * 0.9) * 0.6 + 0.55);
  const syllable = Math.abs(Math.sin(t * 9.1) * Math.sin(t * 5.3 + 1) + 0.35 * Math.sin(t * 17.7));
  return Math.min(1, phrase * (0.25 + 0.95 * syllable));
}

function makeAgents(count: number): CoreAgent[] {
  const pattern: CoreAgent["status"][] = ["running", "idle", "running", "paused", "idle", "running", "error", "idle"];
  return Array.from({ length: count }, (_, i) => ({
    id: `agent-${i}`,
    name: i < NAMES.length ? NAMES[i] : `${NAMES[i % NAMES.length]} ${Math.floor(i / NAMES.length) + 1}`,
    status: pattern[i % pattern.length],
  }));
}

const debug: CoreDebug = {
  stats: true,
  passes: query.get("passes") === "1",
  uncapped: query.get("uncapped") === "1",
  age: Number(query.get("age") ?? 0),
};

function Preview() {
  const [persona, setPersona] = useState(pick("persona", PERSONAS, "jarvis"));
  const [state, setState] = useState(pick("state", STATES, "idle"));
  const [quality, setQuality] = useState(pick("quality", QUALITIES, "high"));
  const [count, setCount] = useState(Number(query.get("agents") ?? 9));
  const [level, setLevel] = useState(Number(query.get("level") ?? -1));
  const [stats, setStats] = useState<CoreStats | null>(null);
  const [gpu, setGpu] = useState("");
  const [picked, setPicked] = useState("");
  const [mounted, setMounted] = useState(true);
  const mini = query.get("mini") === "1";
  const agents = useMemo(() => makeAgents(count), [count]);

  const levels = useMemo(() => {
    const out: CoreLevels = { mic: 0, voice: 0 };
    return () => {
      const value = level >= 0 ? level : fakeSpeech(performance.now() / 1000);
      out.mic = state === "listening" ? value : 0;
      out.voice = state === "speaking" ? value : 0;
      return out;
    };
  }, [level, state]);

  const bench = useMemo<CoreBench>(() => ({
    debug,
    mode: pick("mode", ["worker", "page", "orb"] as const, "worker"),
    onStats: (next, name) => { setStats(next); setGpu(name); },
  }), []);

  // The screenshot script drives the page through this handle.
  Object.assign(window, { corePreview: { setPersona, setState, setQuality, setCount, setLevel, setMounted, stats, gpu } });

  return (
    <div className="bench" data-mini={mini || undefined}>
      {mounted && (
        <CommandCore
          className={mini ? "bench__mini" : "bench__core"}
          persona={persona}
          state={state}
          quality={quality}
          agents={agents}
          getLevels={levels}
          variant={mini ? "mini" : "full"}
          onAgentSelect={(id) => setPicked(id)}
          bench={bench}
        />
      )}
      {query.get("chrome") !== "0" && (
        <aside className="bench__panel">
          <Row label="Persona" options={PERSONAS} value={persona} onPick={setPersona} />
          <Row label="State" options={STATES} value={state} onPick={setState} />
          <Row label="Quality" options={QUALITIES} value={quality} onPick={setQuality} />
          <label>Agents {count}<input type="range" min={0} max={60} value={count} onChange={(e) => setCount(Number(e.target.value))} /></label>
          <label>Level {level < 0 ? "speech" : level.toFixed(2)}<input type="range" min={-0.05} max={1} step={0.05} value={level} onChange={(e) => setLevel(Number(e.target.value))} /></label>
          <button type="button" onClick={() => setMounted((on) => !on)}>{mounted ? "Unmount" : "Mount"}</button>
          <output>
            {stats
              ? `${stats.fps.toFixed(0)} fps  ${stats.frameMs.toFixed(1)} ms\nGPU ${stats.gpuMs?.toFixed(2) ?? "n/a"} ms  CPU ${stats.cpuMs.toFixed(2)} ms\nlevel ${stats.level.toFixed(2)}  scale ${stats.renderScale.toFixed(2)}\n${stats.particles.toLocaleString()} particles\n${stats.passes ? `${Object.entries(stats.passes).map(([k, v]) => `${k} ${v.toFixed(2)}`).join("  ")}\n` : ""}${gpu}\n${picked}`
              : "starting"}
          </output>
        </aside>
      )}
    </div>
  );
}

function Row<T extends string>({ label, options, value, onPick }: { label: string; options: readonly T[]; value: T; onPick: (value: T) => void }) {
  return (
    <div className="bench__row" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option} type="button" aria-pressed={option === value} onClick={() => onPick(option)}>{option}</button>
      ))}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><Preview /></StrictMode>);
