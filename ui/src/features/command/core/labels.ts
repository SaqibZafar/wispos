import { URGENCY } from "./agent-orbits";
import { ANCHOR_STRIDE, type AgentStatus } from "./protocol";

/** Space between a node and its name, px. */
const GAP = 9;
/** How often names are re-tested for collisions; positions follow every frame. */
const SETTLE_MS = 120;
/** A name must clear this much to appear, and may lose this much before it goes. */
const SLACK = 4;
const NODE = 8;

export interface LabelBox {
  x: number;
  y: number;
  /** Node radius. */
  radius: number;
  width: number;
  height: number;
  urgency: number;
  side: 1 | -1;
  shown: boolean;
}

function collides(a: LabelBox, side: number, b: LabelBox, slack: number): boolean {
  const near = a.x + side * (a.radius + GAP);
  const left = (side > 0 ? near : near - a.width) - slack;
  const right = left + a.width + slack * 2;
  const reach = (a.height + b.height) / 2 + slack;
  if (b.shown) {
    const from = b.side > 0 ? b.x + b.radius + GAP : b.x - b.radius - GAP - b.width;
    if (left < from + b.width && right > from && Math.abs(a.y - b.y) < reach) return true;
  }
  // Names also stay off other agents' nodes.
  return left < b.x + NODE && right > b.x - NODE && Math.abs(a.y - b.y) < a.height / 2 + NODE;
}

/**
 * Decides which names show and on which side. Urgent agents choose first, and
 * a visible name is not given up for a marginal overlap, so nothing flickers.
 */
export function arrangeLabels(boxes: readonly LabelBox[], order: readonly number[], count: number, width: number) {
  const before = boxes.map((box) => box.shown);
  for (const box of boxes) box.shown = false;
  for (const index of order) {
    if (index >= count) continue;
    const box = boxes[index];
    const slack = before[index] ? -SLACK : SLACK;
    // Outwards by default; the middle of the picture keeps its last side.
    const across = box.x - width / 2;
    const outward = Math.abs(across) < 24 ? box.side : across > 0 ? 1 : -1;
    for (const side of [outward, -outward] as const) {
      const far = box.x + side * (box.radius + GAP + box.width);
      if (far < 4 || far > width - 4) continue;
      let clear = true;
      for (let i = 0; i < count && clear; i++) if (i !== index && collides(box, side, boxes[i], slack)) clear = false;
      if (!clear) continue;
      box.side = side as 1 | -1;
      box.shown = true;
      break;
    }
  }
}

interface Item extends LabelBox { element: HTMLElement; name: HTMLElement; near: number; left: number; top: number }

/** Keeps the DOM names on their nodes by writing transforms straight to the elements. */
export class AgentLabels {
  /** Index of the agent under the pointer or keyboard focus. */
  hovered = -1;
  private items: Item[] = [];
  private order: number[] = [];
  private settled = 0;
  private readonly abort = new AbortController();

  constructor(private readonly root: HTMLElement) {
    const { signal } = this.abort;
    const point = (event: Event) => {
      const target = (event.target as HTMLElement).closest<HTMLElement>("[data-agent]");
      this.hovered = this.items.findIndex((item) => item.element === target);
      this.settled = 0;
    };
    const leave = () => { this.hovered = -1; this.settled = 0; };
    root.addEventListener("pointerover", point, { signal });
    root.addEventListener("pointerout", leave, { signal });
    root.addEventListener("focusin", (event) => { if ((event.target as HTMLElement).matches(":focus-visible")) point(event); }, { signal });
    root.addEventListener("focusout", leave, { signal });
    document.fonts?.ready.then(() => { if (!signal.aborted) this.collect(); });
  }

  /** Call after the list has rendered. Reads each width once, never while moving. */
  collect() {
    const previous = new Map(this.items.map((item) => [item.element, item]));
    this.items = Array.from(this.root.children, (child) => {
      const element = child as HTMLElement;
      const name = element.firstElementChild as HTMLElement;
      const old = previous.get(element);
      return {
        element, name,
        x: old?.x ?? 0, y: old?.y ?? 0, near: old?.near ?? -1, left: old?.left ?? -1, top: old?.top ?? -1,
        radius: old?.radius ?? 12, side: old?.side ?? 1, shown: old?.shown ?? false,
        width: name.offsetWidth, height: name.offsetHeight,
        urgency: URGENCY[element.dataset.status as AgentStatus] ?? 4,
      };
    });
    this.settled = 0;
  }

  place(anchors: Float32Array, count: number) {
    const { items } = this;
    const shown = Math.min(count, items.length);
    const ratio = window.devicePixelRatio || 1;
    for (let i = 0; i < shown; i++) {
      const item = items[i];
      const o = i * ANCHOR_STRIDE;
      item.x = anchors[o];
      item.y = anchors[o + 1];
      item.radius = anchors[o + 3];
      // Whole device pixels keep the text crisp, and spare a write when nothing moved.
      const left = Math.round(item.x * ratio) / ratio;
      const top = Math.round(item.y * ratio) / ratio;
      if (left !== item.left || top !== item.top) {
        item.left = left;
        item.top = top;
        item.element.style.transform = `translate3d(${left}px, ${top}px, 0)`;
      }
      const near = Math.round(anchors[o + 2] * 10);
      if (near !== item.near) {
        item.near = near;
        item.element.style.setProperty("--near", String(near / 10));
      }
    }
    const now = performance.now();
    if (now - this.settled > SETTLE_MS) {
      this.settled = now;
      this.arrange(shown);
    }
  }

  private arrange(count: number) {
    const { items, hovered } = this;
    this.order = items.map((_, i) => i).sort((a, b) =>
      Number(b === hovered) - Number(a === hovered) || items[a].urgency - items[b].urgency || Number(items[b].shown) - Number(items[a].shown) || a - b);
    const sides = items.map((item) => item.side);
    const visible = items.map((item) => item.shown);
    arrangeLabels(items, this.order, count, this.root.clientWidth);
    items.forEach((item, i) => {
      if (i === hovered && !item.shown) item.shown = true;
      // Never slide a visible name across its node: fade it out, then show it over there.
      if (visible[i] && item.shown && item.side !== sides[i]) { item.shown = false; item.side = sides[i]; }
      if (item.side !== sides[i] || !item.element.dataset.side) item.element.dataset.side = item.side > 0 ? "right" : "left";
      if (item.shown !== visible[i] || !item.element.dataset.shown) item.element.dataset.shown = String(item.shown);
      item.element.toggleAttribute("data-hover", i === hovered);
      item.element.toggleAttribute("data-placed", i < count);
    });
  }

  dispose() {
    this.abort.abort();
    this.items = [];
  }
}
