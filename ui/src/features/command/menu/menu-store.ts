import { useSyncExternalStore } from "react";

/** Where the full menu opens: at its top, or straight at the settings. */
export type MenuPart = "all" | "settings";

let opened: MenuPart | null = null;
let opener: HTMLElement | null = null;
const listeners = new Set<() => void>();

function set(next: MenuPart | null) {
  if (opened === next) return;
  // Taken before the menu draws: its field takes focus as it mounts.
  if (!opened && next && typeof document !== "undefined") {
    const active = document.activeElement;
    opener = active instanceof HTMLElement && active !== document.body ? active : null;
  }
  opened = next;
  for (const listener of [...listeners]) listener();
}

/** The full menu of the command interface. Anything may open it: the top bar, a key, or the assistant. */
export const openCommandMenu = (part: MenuPart = "all"): void => set(part);
export const closeCommandMenu = (): void => set(null);
export const toggleCommandMenu = (): void => set(opened ? null : "all");

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const read = () => opened;

/** What had focus when the menu opened, handed over once so focus can go back there on close. */
export const takeMenuOpener = (): HTMLElement | null => {
  const element = opener;
  opener = null;
  return element;
};

/** The part it is open at, or null while it is closed. */
export const useCommandMenu = (): MenuPart | null => useSyncExternalStore(subscribe, read, read);
