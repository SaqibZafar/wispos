import { useEffect, useLayoutEffect } from "react";
import { useVoiceAssistant, VoiceAssistantProvider } from "../voice/VoiceAssistantProvider";
import { publishVoice } from "./voice-store";

function Publisher() {
  const voice = useVoiceAssistant();
  useLayoutEffect(() => publishVoice(voice), [voice]);
  useEffect(() => () => publishVoice(null), []);
  return null;
}

/** Loaded on demand: the classic interface never downloads or runs any of it. */
export default function VoiceHost() {
  return <VoiceAssistantProvider><Publisher /></VoiceAssistantProvider>;
}
