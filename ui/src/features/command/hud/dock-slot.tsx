import { useCallback, useSyncExternalStore } from "react";
import { useCommandTheme } from "./command-theme";

export type DockPlace = "sidebar" | "nav";
interface DockSlot {
  element: HTMLElement;
  place: DockPlace;
}

let slot: DockSlot | null = null;
const listeners = new Set<() => void>();

function setSlot(next: DockSlot | null) {
  slot = next;
  for (const listener of [...listeners]) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const getSlot = () => slot;

/** Where the dock belongs: the foot of the open sidebar, or the end of the phone navigation. Renders nothing in the classic interface. */
export function CommandDockSlot({ place = "sidebar", open = true, className }: { place?: DockPlace; open?: boolean; className?: string }) {
  const ref = useCallback((element: HTMLElement | null) => setSlot(element && { element, place }), [place]);
  return useCommandTheme() && open ? <div ref={ref} data-dock-slot={place} className={className} /> : null;
}

export const useDockSlot = () => useSyncExternalStore(subscribe, getSlot, getSlot);
