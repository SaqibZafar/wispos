import { createContext, useContext, type ReactNode } from "react";
import type { VoiceAssistant } from "../contract";

const VoiceAssistantContext = createContext<VoiceAssistant | null>(null);

/** Mounted once, above the router outlet, so a conversation survives navigation. */
export function VoiceAssistantProvider({ children }: { children: ReactNode }) {
  return <VoiceAssistantContext.Provider value={null}>{children}</VoiceAssistantContext.Provider>;
}

export function useVoiceAssistant(): VoiceAssistant | null {
  return useContext(VoiceAssistantContext);
}
