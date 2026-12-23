import { Aperture, PanelsTopLeft, type LucideIcon } from "lucide-react";
import { updateCommandPreferences, useCommandPreferences, type InterfaceMode } from "../preferences";

/** Both views show the same company; the shortcut toggles between them anywhere. */
export const INTERFACE_SHORTCUT = "Ctrl+Shift+K";

export function setInterfaceMode(interfaceMode: InterfaceMode) {
  updateCommandPreferences({ interfaceMode });
}

/** The entry that leads to the other interface, for menus in both. */
export function useInterfaceSwitch(): { label: string; description: string; icon: LucideIcon; onClick: () => void } {
  const command = useCommandPreferences().interfaceMode === "command";
  return {
    label: command ? "Classic view" : "Command view",
    description: command ? "Go back to the original interface." : "Open the voice and command screen.",
    icon: command ? PanelsTopLeft : Aperture,
    onClick: () => setInterfaceMode(command ? "classic" : "command"),
  };
}
