import { Aperture, PanelsTopLeft, type LucideIcon } from "lucide-react";
import { PERSONAS } from "../contract";
import { updateCommandPreferences, useCommandPreferences, type InterfaceMode } from "../preferences";

/** Both views show the same company; the shortcut toggles between them anywhere. */
export const INTERFACE_SHORTCUT = "Ctrl+Shift+K";

export function setInterfaceMode(interfaceMode: InterfaceMode) {
  updateCommandPreferences({ interfaceMode });
}

/** The entry that leads to the other interface, for menus in both. The way back is named after the assistant people chose. */
export function useInterfaceSwitch(): { label: string; description: string; icon: LucideIcon; onClick: () => void } {
  const { interfaceMode, persona } = useCommandPreferences();
  const command = interfaceMode === "command";
  return {
    label: command ? "Classic view" : `${PERSONAS[persona].name} view`,
    description: command ? "Go back to the original interface." : "Open the voice and command screen.",
    icon: command ? PanelsTopLeft : Aperture,
    onClick: () => setInterfaceMode(command ? "classic" : "command"),
  };
}
