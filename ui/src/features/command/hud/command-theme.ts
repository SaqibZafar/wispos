import { useSyncExternalStore } from "react";
import { PERSONA_IDS, type PersonaId } from "../contract";

/**
 * `<html data-command>` is the only switch for the command look. The boot
 * script in index.html sets it before the first paint, CommandRuntime keeps it
 * in step with the preferences.
 */
const listeners = new Set<() => void>();

/** The persona the page is dressed as, or null in the classic interface. */
export function commandTheme(): PersonaId | null {
  if (typeof document === "undefined") return null;
  const value = document.documentElement.dataset.command;
  return PERSONA_IDS.find((id) => id === value) ?? null;
}

export function applyCommandTheme(persona: PersonaId | null) {
  if (commandTheme() === persona) return;
  const { dataset } = document.documentElement;
  if (persona) dataset.command = persona;
  else delete dataset.command;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export const useCommandTheme = () => useSyncExternalStore(subscribe, commandTheme, () => null);
