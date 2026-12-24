import { useSyncExternalStore } from "react";
import { DEVICE_STORAGE_KEYS } from "@/lib/device-storage";
import { PERSONA_IDS, type CoreQuality, type PersonaId } from "./contract";

export type InterfaceMode = "command" | "classic";

export interface CommandPreferences {
  /** "classic" is the original interface, unchanged. */
  interfaceMode: InterfaceMode;
  persona: PersonaId;
  /** Speak replies aloud. */
  speakReplies: boolean;
  /** Listen for the wake word while the window is open. */
  handsFree: boolean;
  volume: number;
  speechRate: number;
  microphoneId: string | null;
  quality: CoreQuality;
  /** The note at the way back has been shown in the classic interface. */
  classicNoteSeen: boolean;
}

export const DEFAULT_COMMAND_PREFERENCES: CommandPreferences = {
  interfaceMode: "command",
  persona: "jarvis",
  speakReplies: true,
  handsFree: false,
  volume: 0.9,
  speechRate: 1,
  microphoneId: null,
  quality: "auto",
  classicNoteSeen: false,
};

const oneOf = <T extends string>(value: unknown, options: readonly T[], fallback: T): T =>
  options.includes(value as T) ? value as T : fallback;
const inRange = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;

export function parseCommandPreferences(raw: string | null): CommandPreferences {
  const d = DEFAULT_COMMAND_PREFERENCES;
  let value: Partial<Record<keyof CommandPreferences, unknown>> = {};
  try {
    const parsed: unknown = JSON.parse(raw ?? "{}");
    if (parsed && typeof parsed === "object") value = parsed;
  } catch {
    // Unreadable settings fall back to the defaults.
  }
  return {
    interfaceMode: oneOf(value.interfaceMode, ["command", "classic"], d.interfaceMode),
    persona: oneOf(value.persona, PERSONA_IDS, d.persona),
    speakReplies: typeof value.speakReplies === "boolean" ? value.speakReplies : d.speakReplies,
    handsFree: typeof value.handsFree === "boolean" ? value.handsFree : d.handsFree,
    volume: inRange(value.volume, 0, 1, d.volume),
    speechRate: inRange(value.speechRate, 0.7, 1.4, d.speechRate),
    microphoneId: typeof value.microphoneId === "string" ? value.microphoneId : d.microphoneId,
    quality: oneOf(value.quality, ["auto", "high", "balanced", "low"], d.quality),
    classicNoteSeen: typeof value.classicNoteSeen === "boolean" ? value.classicNoteSeen : d.classicNoteSeen,
  };
}

const KEY = DEVICE_STORAGE_KEYS.commandInterface;
const listeners = new Set<() => void>();

function read(): CommandPreferences {
  try {
    return parseCommandPreferences(window.localStorage.getItem(KEY));
  } catch {
    return DEFAULT_COMMAND_PREFERENCES;
  }
}

let current = read();

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== KEY) return;
    current = read();
    for (const listener of listeners) listener();
  });
}

export const getCommandPreferences = () => current;

export function updateCommandPreferences(patch: Partial<CommandPreferences>) {
  current = { ...current, ...patch };
  try {
    window.localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // Storage is blocked: the choice still applies until the window closes.
  }
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function useCommandPreferences(): CommandPreferences {
  return useSyncExternalStore(subscribe, getCommandPreferences, getCommandPreferences);
}
