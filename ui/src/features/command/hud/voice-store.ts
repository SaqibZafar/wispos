import { useEffect, useSyncExternalStore } from "react";
import type { CoreLevels, VoiceAssistant, VoiceAvailability } from "../contract";

/**
 * The provider mounts beside the routes and publishes here. Wrapping the routes
 * in it would remount every page whenever the interface is switched.
 */
let assistant: VoiceAssistant | null = null;
let failed = false;
/** When the current exchange began, and when the last one ended. */
let busySince = 0;
let quietSince = 0;
let demand = 0;
const listeners = new Set<() => void>();
const emit = () => { for (const listener of [...listeners]) listener(); };
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function publishVoice(next: VoiceAssistant | null) {
  if (next === assistant) return;
  const wasIdle = (assistant?.phase ?? "idle") === "idle";
  const isIdle = (next?.phase ?? "idle") === "idle";
  if (wasIdle && !isIdle) busySince = Date.now();
  if (!wasIdle && isIdle) quietSince = Date.now();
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
