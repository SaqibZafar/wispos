import { useEffect, useSyncExternalStore } from "react";
import type { CoreLevels, VoiceAssistant, VoiceAvailability } from "../contract";

/**
 * The provider mounts beside the routes and publishes here. Wrapping the routes
 * in it would remount every page whenever the interface is switched.
 */
let assistant: VoiceAssistant | null = null;
let failed = false;
/** When the assistant last became busy, and the last moment it was busy or wrote something. */
let busySince = 0;
let quietSince = 0;
let demand = 0;
const listeners = new Set<() => void>();
const emit = () => { for (const listener of [...listeners]) listener(); };
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

const isBusy = (voice: VoiceAssistant | null) =>
  voice !== null && (voice.phase !== "idle" || voice.working || voice.turns[voice.turns.length - 1]?.live === true);
const newest = (voice: VoiceAssistant | null) => {
  const turn = voice?.turns[voice.turns.length - 1];
  return turn ? `${turn.id}\n${turn.text}` : "";
};

export function publishVoice(next: VoiceAssistant | null) {
  if (next === assistant) return;
  const was = isBusy(assistant);
  const is = isBusy(next);
  const now = Date.now();
  if (!was && is) busySince = now;
  // An answer that arrives without a busy phase, such as one written at once, starts its hold too;
  // what the first view brings was said before this page.
  if (was || is || (assistant !== null && newest(next) !== "" && newest(next) !== newest(assistant))) quietSince = now;
  assistant = next;
  emit();
}

export function setVoiceFailed(next: boolean) {
  if (next === failed) return;
  failed = next;
  emit();
}

export const getVoice = () => assistant;
export const getExchange = () => ({ busySince, quietSince });

/** Re-renders only when the selected value changes; select primitives or stable references. */
export function useVoice<T>(select: (voice: VoiceAssistant | null) => T): T {
  const read = () => select(assistant);
  return useSyncExternalStore(subscribe, read, read);
}

/** A request is still worked on while nobody waits for its answer any more: it can be stopped from the bar. */
export const useUnattendedWork = () => useVoice((voice) => voice !== null && voice.working && voice.phase === "idle" && !voice.stopping);

/** Adds what the assistant cannot say itself: its code is still on the way, or cannot run. */
export type VoiceStatus = VoiceAvailability | "failed";
const readStatus = (): VoiceStatus => assistant?.availability ?? (failed ? "failed" : "starting");
export const useVoiceStatus = () => useSyncExternalStore(subscribe, readStatus, readStatus);

const SILENCE: CoreLevels = { mic: 0, voice: 0 };
/** Read once per frame by the core; never causes a render. */
export const getVoiceLevels = (): CoreLevels => assistant?.getLevels() ?? SILENCE;

/** The settings page needs the assistant in the classic interface as well. */
export function useVoiceDemand() {
  useEffect(() => {
    demand += 1;
    emit();
    return () => {
      demand -= 1;
      emit();
    };
  }, []);
}

const isWanted = () => demand > 0;
export const useVoiceWanted = () => useSyncExternalStore(subscribe, isWanted, isWanted);
