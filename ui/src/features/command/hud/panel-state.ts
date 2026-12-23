import { useSyncExternalStore } from "react";
import { DEVICE_STORAGE_KEYS } from "@/lib/device-storage";

export type PanelId = "overview" | "agents" | "tasks" | "attention" | "conversation" | "activity" | "setup" | "assistant";

/** Under the registered prefix, so signing out keeps it with the other display preferences. */
const KEY = `${DEVICE_STORAGE_KEYS.commandInterface}.collapsed-panels`;
const listeners = new Set<() => void>();

function read(): readonly string[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

let collapsed = read();

export function togglePanel(id: PanelId) {
  collapsed = collapsed.includes(id) ? collapsed.filter((other) => other !== id) : [...collapsed, id];
  try {
    window.localStorage.setItem(KEY, JSON.stringify(collapsed));
  } catch {
    // Storage is blocked: the panels stay as they are until the window closes.
  }
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function usePanelCollapsed(id: PanelId): boolean {
  const isCollapsed = () => collapsed.includes(id);
  return useSyncExternalStore(subscribe, isCollapsed, isCollapsed);
}
