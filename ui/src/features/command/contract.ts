import type { CommanderConfirmation } from "@paperclipai/shared";

/**
 * Contract between the parts of the command interface. Each part imports
 * from here and never from another part's internals:
 *
 * - desktop/src/voice   native speech engine (separate process, WispOS desktop only)
 * - desktop/src         the window itself: full screen, one id for each start
 * - command/voice       microphone, speaker, conversation control in the page
 * - command/core        GPU-rendered core, drawn from a worker
 * - command/hud         panels, shell, routing, settings
 * - command/commander   the page of the commander: its soul, its instructions, its memory
 */

// ------------------------------------------------------------------ personas

export const PERSONA_IDS = ["wisp", "ultron"] as const;
export type PersonaId = (typeof PERSONA_IDS)[number];

export interface Persona {
  id: PersonaId;
  name: string;
  tagline: string;
  /** What to say to be heard best, for the instructions on screen. A name as short as "Wisp" needs a word before it. */
  call: string;
  wakeWords: readonly string[];
}

export const PERSONAS: Record<PersonaId, Persona> = {
  wisp: { id: "wisp", name: "Wisp", tagline: "Calm, precise, British", call: "Hey Wisp", wakeWords: ["wisp", "whisp"] },
  ultron: { id: "ultron", name: "Ultron", tagline: "Deep, metallic, British", call: "Ultron", wakeWords: ["ultron", "altron", "ultra on"] },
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
  /** The operator's words an answer is about, as it may come after a later question; empty for a remark that answers nothing. */
  question?: string;
}

export interface VoiceAssistant {
  availability: VoiceAvailability;
  /** Human-readable cause for `error`, or install progress detail. */
  detail: string | null;
  installProgress: number | null;
  /** Conversation phase; the HUD merges it with company activity into CoreState. */
  phase: "idle" | "listening" | "thinking" | "speaking";
  /** The operator is saying something to it, or holds the button; false while it only listens in case something follows its answer. */
  attending: boolean;
  micOn: boolean;
  /** Live transcription of the current utterance. */
  partial: string;
  turns: readonly VoiceTurn[];
  /** A word that is only said in passing, such as "Yes?", while it is said; it is not kept with the turns. */
  passing: string | null;
  /** When the operator last called it, or held the button in vain; 0 if never. What was said before that is over. */
  calledAt: number;
  /** What the commander is doing for the request, such as "Reading the tasks of Acme"; null while it only thinks or writes. */
  activity: string | null;
  /**
   * Actions that wait for the operator's word. `decide`, behind the two buttons, answers all that are shown. A spoken or
   * typed yes or no answers those the last question was about; when it was about something else the commander hears it.
   */
  confirmations: readonly CommanderConfirmation[];
  /** A request is still being worked on, also when its answer will not be spoken any more. */
  working: boolean;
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
  /** The operator's word on all the confirmations that are shown. */
  decide: (agreed: boolean) => void;
  /** Speaks a sample in the given persona. */
  preview: (persona: PersonaId) => void;
  /**
   * Stop, as the button means it: while an answer is read aloud, only the
   * voice; otherwise the requests that are still being worked on.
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

/** The desktop app's window. */
export interface DesktopWindowState {
  fullScreen: boolean;
  /** The setting: every start of the app opens in full screen. */
  opensFullScreen: boolean;
}

/** `window.wisposDesktop`, exposed by desktop/src/preload.js. Absent in a browser. */
export interface WisposDesktopBridge {
  version: 1;
  /**
   * Another one for each start of the app, the same in all its windows and
   * after a reload. Absent in desktop apps before 0.5.
   */
  startId?: string;
  /** Absent in desktop apps before 0.5. F11 works in every page without the page's help. */
  window?: {
    getState: () => Promise<DesktopWindowState>;
    onState: (listener: (state: DesktopWindowState) => void) => () => void;
    setFullScreen: (on: boolean) => void;
    setOpensFullScreen: (on: boolean) => void;
  };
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
