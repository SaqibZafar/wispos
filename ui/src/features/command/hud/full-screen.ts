import { useEffect, useState, useSyncExternalStore } from "react";
import type { DesktopWindowState } from "../contract";

/** F11 belongs to the desktop app's window; in a browser it is the browser's own key. */
export const FULL_SCREEN_KEY = "F11";

const desktopWindow = () => window.wisposDesktop?.window;

/** The desktop app's window, or null outside the app, in an app before 0.5, and until the app has answered. */
export function useDesktopWindow(): DesktopWindowState | null {
  const [state, setState] = useState<DesktopWindowState | null>(null);
  useEffect(() => {
    const bridge = desktopWindow();
    if (!bridge) return;
    let live = true;
    // Listening first: a change during the question arrives before or with its answer, never lost.
    const stop = bridge.onState((next) => { if (live) setState(next); });
    bridge.getState().then((next) => { if (live) setState(next); }, () => {});
    return () => {
      live = false;
      stop();
    };
  }, []);
  return state;
}

const subscribeWeb = (listener: () => void) => {
  document.addEventListener("fullscreenchange", listener);
  return () => document.removeEventListener("fullscreenchange", listener);
};
const webFullScreen = () => document.fullscreenElement != null;
const webSupported = () => document.fullscreenEnabled === true && typeof document.documentElement.requestFullscreen === "function";

/**
 * Full screen as a page can drive it: the desktop window when the app offers
 * it, else the browser's Fullscreen API. Null where neither works.
 */
export function useFullScreen(): { on: boolean; toggle: () => void } | null {
  const desktop = useDesktopWindow();
  const web = useSyncExternalStore(subscribeWeb, webFullScreen, () => false);
  const bridge = desktopWindow();
  if (bridge) return desktop && { on: desktop.fullScreen, toggle: () => bridge.setFullScreen(!desktop.fullScreen) };
  if (!webSupported()) return null;
  return {
    on: web,
    // A browser may refuse, for example without a click; the button then simply stays as it is.
    toggle: () => void (web ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {}),
  };
}
