import { useEffect, useRef, useState, type RefObject } from "react";
import { usePrefersReducedMotion } from "@/hooks/usePrefersReducedMotion";
import type { PanelId } from "./panel-state";

/**
 * Each panel hangs on a thin wire from the core. When its data changes, light
 * runs out along the wire and lands on the panel: that is how you see where
 * the news is without reading everything.
 */
type News = (panel: PanelId) => void;
const receivers = new Set<News>();
export const announceNews: News = (panel) => { for (const receive of receivers) receive(panel); };

interface Wire {
  id: PanelId;
  /** Node on the panel's edge, relative to the screen. */
  x: number;
  y: number;
  /** Signed length of the level part, towards the core. */
  stub: number;
  length: number;
  angle: number;
}

const STUB = 26;
/** Level with the panel's title. */
const NODE_Y = 21;
/** The wire fades out at this share of the core area's short side, around its centre. */
const REACH = 0.34;
const RUN_MS = 720;
const FLARE_MS = 1400;

/** Layout position inside `root`, unaffected by the entrance animation. */
function boxIn(root: HTMLElement, element: HTMLElement) {
  let left = 0;
  let top = 0;
  for (let at: Element | null = element; at instanceof HTMLElement && at !== root; at = at.offsetParent) {
    left += at.offsetLeft;
    top += at.offsetTop;
  }
  return { left, top, width: element.offsetWidth, height: element.offsetHeight };
}

export function Wires({ screen, core }: { screen: RefObject<HTMLElement | null>; core: RefObject<HTMLElement | null> }) {
  const [wires, setWires] = useState<Wire[]>([]);
  const layer = useRef<HTMLDivElement>(null);
  const reducedMotion = usePrefersReducedMotion();

  // Not a layout effect: the refs belong to parents, which are set after this component's own.
  useEffect(() => {
    const root = screen.current;
    const target = core.current;
    if (!root || !target) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const area = boxIn(root, target);
      const cx = area.left + area.width / 2;
      const cy = area.top + area.height / 2;
      const reach = Math.min(area.width, area.height) * REACH;
      setWires([...root.querySelectorAll<HTMLElement>("[data-wire]")].flatMap((panel) => {
        const box = boxIn(root, panel);
        const left = panel.dataset.side === "left";
        const x = left ? box.left + box.width : box.left;
        const y = box.top + NODE_Y;
        const stub = left ? STUB : -STUB;
        const dx = cx - (x + stub);
        const dy = cy - y;
        const length = Math.hypot(dx, dy) - reach;
        if (length < 32 || Math.sign(dx) !== Math.sign(stub)) return [];
        return [{ id: panel.dataset.wire as PanelId, x, y, stub, length, angle: Math.atan2(dy, dx) }];
      }));
    };
    const schedule = () => { frame ||= requestAnimationFrame(measure); };
    measure();
    const resize = new ResizeObserver(schedule);
    resize.observe(root);
    for (const panel of root.querySelectorAll("[data-wire]")) resize.observe(panel);
    return () => {
      resize.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [screen, core]);

  useEffect(() => {
    const receive: News = (id) => {
      const wire = layer.current?.querySelector<HTMLElement>(`[data-wire-to="${id}"]`);
      if (!wire) return;
      const panel = screen.current?.querySelector(`[data-wire="${id}"]`);
      const node = panel?.querySelector(".cmd-panel__node");
      const flash = [{ opacity: 1, transform: "rotate(45deg) scale(1.9)" }, { opacity: 0.8, transform: "rotate(45deg)" }];
      const land = (delay: number) => {
        node?.animate(flash, { duration: FLARE_MS, delay, easing: "ease-out" });
        panel?.animate([{ opacity: 0.95 }, { opacity: 0 }], { duration: FLARE_MS, delay, easing: "ease-out", pseudoElement: "::after" });
      };
      if (reducedMotion) {
        land(0);
        return;
      }
      const light = wire.querySelector<HTMLElement>(".cmd-wire__light");
      const run = light?.parentElement?.clientWidth ?? 0;
      light?.animate(
        [
          { transform: `translateX(${run}px)`, opacity: 0 },
          { opacity: 1, offset: 0.25 },
          { transform: "translateX(-100%)", opacity: 1 },
        ],
        { duration: RUN_MS, easing: "cubic-bezier(0.3, 0, 0.5, 1)" },
      );
      land(RUN_MS);
    };
    receivers.add(receive);
    return () => { receivers.delete(receive); };
  }, [reducedMotion, screen]);

  return (
    <div ref={layer} className="cmd-wires" aria-hidden="true">
      {wires.map(({ id, x, y, stub, length, angle }) => (
        <div key={id} data-wire-to={id} className="cmd-wire" style={{ transform: `translate(${x}px, ${y}px)` }}>
          <i className="cmd-wire__stub" style={{ width: Math.abs(stub), left: Math.min(0, stub) }} />
          <i className="cmd-wire__run" style={{ width: length, transform: `translateX(${stub}px) rotate(${angle}rad)` }}>
            <i className="cmd-wire__light" />
          </i>
        </div>
      ))}
    </div>
  );
}
