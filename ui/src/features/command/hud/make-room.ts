import { useEffect, type RefObject } from "react";

/** The share of the core's box that has to stay clear of the words: its outer orbits may pass behind them. */
const VISIBLE = 0.9;
/** Smaller than this the core says nothing any more: it fades out instead. */
const SMALLEST = 0.4;

/**
 * While the words under the core need more room, the core moves to the middle
 * of the space left above them and shrinks to fit it. Where even its smallest
 * size does not fit, it fades out rather than slide under the top bar.
 * Measured only when a size changes; the motion is a CSS transform, so the
 * canvas keeps its size.
 */
export function useMakeRoom(screen: RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    const root = screen.current;
    const bar = root?.querySelector<HTMLElement>(".cmd-top");
    const core = root?.querySelector<HTMLElement>(".cmd-core");
    const foot = root?.querySelector<HTMLElement>(".cmd-foot");
    if (!active || !root || !bar || !core || !foot || typeof ResizeObserver === "undefined") return;
    const fit = () => {
      const from = bar.offsetTop + bar.offsetHeight;
      const to = foot.offsetTop;
      const fits = (to - from) / (core.offsetHeight * VISIBLE);
      const scale = Math.max(SMALLEST, Math.min(1, fits));
      const shift = Math.min(0, (from + to) / 2 - (core.offsetTop + core.offsetHeight / 2));
      core.style.setProperty("--cmd-room-y", `${Math.round(shift)}px`);
      core.style.setProperty("--cmd-room-scale", scale.toFixed(3));
      if (fits < SMALLEST) core.style.setProperty("--cmd-room-fade", "0");
      else core.style.removeProperty("--cmd-room-fade");
    };
    const resize = new ResizeObserver(fit);
    resize.observe(root);
    resize.observe(foot);
    return () => {
      resize.disconnect();
      core.style.removeProperty("--cmd-room-y");
      core.style.removeProperty("--cmd-room-scale");
      core.style.removeProperty("--cmd-room-fade");
    };
  }, [screen, active]);
}
