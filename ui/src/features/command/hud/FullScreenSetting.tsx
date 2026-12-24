import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { FULL_SCREEN_KEY, useDesktopWindow } from "./full-screen";
import { Setting } from "./Setting";

/** Whether WispOS opens in full screen. Renders nothing outside the desktop app, where no page can decide that. */
export function FullScreenSetting() {
  const desktop = useDesktopWindow();
  if (!desktop) return null;
  return (
    <Setting
      title="Open in full screen"
      note={`WispOS fills the screen at every start; ${FULL_SCREEN_KEY} or the full screen button in the top bar switches at any time.`}
      control={(
        <ToggleSwitch
          aria-label="Open in full screen"
          checked={desktop.opensFullScreen}
          onCheckedChange={(on) => window.wisposDesktop?.window?.setOpensFullScreen(on)}
        />
      )}
    />
  );
}
