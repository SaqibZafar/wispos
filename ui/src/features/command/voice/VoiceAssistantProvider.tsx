import { createContext, useContext, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { commanderApi } from "@/api/commander";
import type { VoiceAssistant, WisposDesktopBridge } from "../contract";
import { AppLink } from "./AppLink";
import { Assistant } from "./assistant";
import { SharedAudioContext } from "./audio/audio-context";
import { Microphone } from "./audio/microphone";
import { Speaker } from "./audio/speaker";
import { EngineLink } from "./engine-link";

const AssistantContext = createContext<Assistant | null>(null);

/** One for the window: switching the interface mounts the provider anew, and the conversation goes on. */
let assistant: Assistant | undefined;

function getAssistant(): Assistant {
  if (!assistant) {
    const audio = new SharedAudioContext();
    assistant = new Assistant({
      link: (events) => new EngineLink(events),
      microphone: (events) => new Microphone(audio, events),
      speaker: (events) => new Speaker(audio, events),
      commander: commanderApi,
    });
  }
  return assistant;
}

async function desktopBridge(): Promise<WisposDesktopBridge | null> {
  // For work on the interface in a normal browser; the build leaves this out.
  if (import.meta.env.DEV && window.localStorage.getItem("wispos.mockVoice")) return (await import("./mock-bridge")).mockBridge;
  return window.wisposDesktop ?? null;
}

/** Mounted once, above the router outlet, so a conversation survives navigation. */
export function VoiceAssistantProvider({ children }: { children: ReactNode }) {
  const own = getAssistant();
  useEffect(() => {
    let mounted = true;
    void desktopBridge().then((bridge) => {
      if (mounted) own.start(bridge);
    });
    return () => {
      mounted = false;
      own.stop();
    };
  }, [own]);
  return (
    <AssistantContext.Provider value={own}>
      <AppLink assistant={own} />
      {children}
    </AssistantContext.Provider>
  );
}

const unchanging = () => () => undefined;
const nobody = () => null;

/** Renders the caller whenever anything about the assistant changes; the actions and `getLevels` stay the same. */
export function useVoiceAssistant(): VoiceAssistant | null {
  const view = useContext(AssistantContext)?.view;
  return useSyncExternalStore<VoiceAssistant | null>(view?.subscribe ?? unchanging, view?.get ?? nobody);
}
