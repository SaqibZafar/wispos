/**
 * Contract between the four parts of the command interface. Each part imports
 * from here and never from another part's internals:
 *
 * - desktop/src/voice   native speech engine (separate process, WispOS desktop only)
 * - command/voice       microphone, speaker, conversation control in the page
 * - command/core        GPU-rendered core, drawn from a worker
 * - command/hud         panels, shell, routing, settings
 */

// ------------------------------------------------------------------ personas

export const PERSONA_IDS = ["jarvis", "ultron"] as const;
export type PersonaId = (typeof PERSONA_IDS)[number];

export const PERSONAS: Record<PersonaId, { id: PersonaId; name: string; tagline: string; wakeWords: readonly string[] }> = {
  jarvis: { id: "jarvis", name: "Jarvis", tagline: "Calm, precise, British", wakeWords: ["jarvis", "jervis", "travis"] },
  ultron: { id: "ultron", name: "Ultron", tagline: "Deep, metallic, British", wakeWords: ["ultron", "altron", "ultra on"] },
};

// --------------------------------------------------------------- core visuals

/** What the core shows. `alert` means something failed or needs the operator. */
export type CoreState = "offline" | "idle" | "listening" | "thinking" | "working" | "speaking" | "alert";

export interface CoreAgent {
  id: string;
  name: string;
  /** Normalised from the agent's status and live runs. */
  status: "idle" | "running" | "paused" | "error";
}

export interface CoreLevels {
  /** Microphone and speech output loudness, 0..1. Read once per frame. */
  mic: number;
  voice: number;
}

export type CoreQuality = "auto" | "high" | "balanced" | "low";

export interface CommandCoreProps {
  persona: PersonaId;
  state: CoreState;
  agents: readonly CoreAgent[];
  /** Must be cheap and must not cause a React render; called every frame. */
  getLevels: () => CoreLevels;
  quality: CoreQuality;
  /** "full" fills its parent; "mini" is the small dock orb on other pages. */
  variant?: "full" | "mini";
  onAgentSelect?: (agentId: string) => void;
  className?: string;
}

// -------------------------------------------------------------- voice assistant

export type VoiceAvailability =
  /** Opened in a normal browser: the native engine only exists in the desktop app. */
  | "unsupported"
  /** Models are not on this computer yet. */
  | "needs-install"
  | "installing"
  | "starting"
  | "ready"
  | "error";

export interface VoiceTurn {
  id: string;
  role: "operator" | "assistant";
  text: string;
  at: number;
  /** Still changing: live transcription or a streaming reply. */
  live: boolean;
}

export interface VoiceAssistant {
  availability: VoiceAvailability;
  /** Human-readable cause for `error`, or install progress detail. */
  detail: string | null;
  installProgress: number | null;
  /** Conversation phase; the HUD merges it with company activity into CoreState. */
  phase: "idle" | "listening" | "thinking" | "speaking";
  micOn: boolean;
  /** Live transcription of the current utterance. */
  partial: string;
  turns: readonly VoiceTurn[];
  /** Who answers: the primary agent's name, or null when none is set up. */
  agentName: string | null;
  /** Agents still working on requests that nobody waits for any more: after 45 seconds, or after a silencing. */
  background: readonly { agentId: string; agentName: string }[];
  /** A Stop is being carried out; the conversation says "Stopping" until it is confirmed. */
  stopping: boolean;
  /** STT/TTS timings for the settings page. */
  stats: { sttMs: number | null; firstAudioMs: number | null; sttDevice: string | null; ttsDevice: string | null };
  getLevels: () => CoreLevels;
  install: () => void;
  /** Push to talk. */
  startListening: () => void;
  stopListening: () => void;
  /** Typed command: same path as speech. */
  submit: (text: string) => void;
  /** Speaks a sample in the given persona. */
  preview: (persona: PersonaId) => void;
  /**
   * Stop, as the button means it: while the agent's words or an answer are read
   * aloud, only those; otherwise the requests being waited for, or with none,
   * those working in the background.
   */
  interrupt: () => void;
  /** Only stops speaking and listening; what was asked goes on in the background. */
  silence: () => void;
  /** Stops every request that is still being worked on, whatever is being said. */
  stopWork: () => void;
}

// ------------------------------------------------- desktop bridge (preload API)

export interface EngineStatus {
  phase: "needs-install" | "installing" | "starting" | "ready" | "error" | "stopped";
  /** 0..1 while installing. */
  progress: number | null;
  detail: string | null;
  sttDevice: string | null;
  ttsDevice: string | null;
}

/** `window.wisposDesktop`, exposed by desktop/src/preload.js. Absent in a browser. */
export interface WisposDesktopBridge {
  version: 1;
  voice: {
    getStatus: () => Promise<EngineStatus>;
    onStatus: (listener: (status: EngineStatus) => void) => () => void;
    /** Downloads missing models, verifies them, then starts the engine. */
    install: () => Promise<void>;
    /** Starts the engine if installed. Safe to call repeatedly. */
    start: () => Promise<void>;
    /**
     * Asks for a direct channel to the engine process. The port arrives as a
     * window message: `{ type: "wispos:voice-port" }` with `event.ports[0]`,
     * and `event.source === window`. A new request replaces the old port.
     */
    connect: () => void;
  };
}

/** Page -> engine. Audio is mono Float32 PCM, 16 kHz, about 32 ms (512 samples) a message, buffer transferred. */
export type EngineRequest =
  | { type: "listen"; mode: "off" | "push-to-talk" | "hands-free" }
  | { type: "audio"; pcm: Float32Array }
  /** Push-to-talk released: finish the utterance now. */
  | { type: "end-turn" }
  | { type: "cancel-turn" }
  /** Queue text. Parts of one reply share `id` and are spoken in order; `last` closes it. */
  | { type: "speak"; id: string; text: string; persona: PersonaId; speed: number; last: boolean }
  | { type: "cancel-speech" };

/** Engine -> page. */
export type EngineEvent =
  | { type: "speech-start" }
  | { type: "partial"; text: string }
  /** `sttMs`: end of speech to final text. */
  | { type: "final"; text: string; sttMs: number }
  /** Utterance dropped: silence, noise or cancelled. */
  | { type: "no-speech" }
  | { type: "audio"; id: string; seq: number; sampleRate: number; pcm: Float32Array; synthMs: number }
  | { type: "speak-done"; id: string }
  | { type: "error"; message: string };

declare global {
  interface Window {
    wisposDesktop?: WisposDesktopBridge;
  }
}
