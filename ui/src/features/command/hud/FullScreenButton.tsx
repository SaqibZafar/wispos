import { useEffect } from "react";
import { Maximize, Minimize } from "lucide-react";
import { useOptionalToastActions } from "@/context/ToastContext";
import { useCommandPreferences } from "../preferences";
import { FULL_SCREEN_KEY, useDesktopWindow, useFullScreen } from "./full-screen";

/** Fills the screen with WispOS, and back. Renders nothing where a window cannot do that. */
export function FullScreenButton() {
  const fullScreen = useFullScreen();
  if (!fullScreen) return null;
  const label = fullScreen.on ? "Leave full screen" : "Full screen";
  return (
    <button
      type="button"
      className="cmd-icon"
      aria-label={label}
      aria-pressed={fullScreen.on}
      title={`${label} (${FULL_SCREEN_KEY})`}
      onClick={fullScreen.toggle}
    >
      {fullScreen.on ? <Minimize aria-hidden="true" /> : <Maximize aria-hidden="true" />}
    </button>
  );
}

/** Once for each start: the classic view has no full screen button, and Windows' title bar is gone. */
let noteShown = false;

/** Only for tests: a new start. */
export const resetFullScreenNote = () => { noteShown = false; };

/** In the classic view of the desktop app, says once how to leave full screen. */
export function FullScreenNote() {
  const desktop = useDesktopWindow();
  const classic = useCommandPreferences().interfaceMode === "classic";
  const toasts = useOptionalToastActions();
  const due = classic && desktop?.fullScreen === true;
  useEffect(() => {
    if (!due || !toasts || noteShown) return;
    noteShown = true;
    toasts.pushToast({ title: `Press ${FULL_SCREEN_KEY} to leave full screen`, tone: "info" });
  }, [due, toasts]);
  return null;
}
