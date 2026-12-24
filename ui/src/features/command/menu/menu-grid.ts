/** Where the arrow keys lead in the menu's grid, worked out from where the entries are drawn. */

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type Direction = "up" | "down" | "left" | "right";

export const ARROWS: Readonly<Record<string, Direction>> = {
  ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
};

const SLACK = 4;
const right = (box: Box) => box.left + box.width;
const bottom = (box: Box) => box.top + box.height;
const middleY = (box: Box) => box.top + box.height / 2;
const middleX = (box: Box) => box.left + box.width / 2;
const overlapsX = (a: Box, b: Box) => Math.min(right(a), right(b)) - Math.max(a.left, b.left) > SLACK;

/**
 * The entry the arrow points at, or `from` when there is none. Up and down stay
 * in the column; left and right go to the nearest column on that side, to the
 * entry level with this one or the closest to it.
 */
export function nextInDirection(boxes: readonly Box[], from: number, direction: Direction): number {
  const here = boxes[from];
  if (!here) return from;
  let best = from;
  let bestScore = Number.POSITIVE_INFINITY;

  boxes.forEach((box, index) => {
    if (index === from || box.width === 0 || box.height === 0) return;
    let score: number;
    if (direction === "up" || direction === "down") {
      const ahead = direction === "down" ? box.top >= bottom(here) - SLACK : bottom(box) <= here.top + SLACK;
      if (!ahead || !overlapsX(here, box)) return;
      const gap = direction === "down" ? box.top - bottom(here) : here.top - bottom(box);
      // Chips share a line: the one nearest below the start of this entry.
      score = Math.max(0, gap) * 1000 + Math.abs(box.left - here.left);
    } else {
      const ahead = direction === "right" ? box.left >= right(here) - SLACK : right(box) <= here.left + SLACK;
      if (!ahead) return;
      const gap = direction === "right" ? box.left - right(here) : here.left - right(box);
      // The nearest column first (a row's own buttons are nearest of all), then the line level with this one.
      const level = Math.abs(middleY(box) - middleY(here));
      score = Math.round(Math.max(0, gap) / 24) * 1e7 + level * 10 + Math.abs(middleX(box) - middleX(here)) / 1e3;
    }
    if (score < bestScore) {
      bestScore = score;
      best = index;
    }
  });
  return best;
}
