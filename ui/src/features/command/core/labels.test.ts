import { describe, expect, it } from "vitest";
import { arrangeLabels, type LabelBox } from "./labels";

const WIDTH = 1000;
const box = (x: number, y: number, patch: Partial<LabelBox> = {}): LabelBox =>
  ({ x, y, radius: 12, width: 90, height: 18, urgency: 3, side: 1, shown: false, ...patch });
const arrange = (boxes: LabelBox[]) =>
  arrangeLabels(boxes, boxes.map((_, i) => i).sort((a, b) => boxes[a].urgency - boxes[b].urgency), boxes.length, WIDTH);

const span = (item: LabelBox): [number, number] =>
  item.side > 0 ? [item.x + item.radius, item.x + item.radius + item.width] : [item.x - item.radius - item.width, item.x - item.radius];

describe("arrangeLabels", () => {
  it("points names away from the core", () => {
    const boxes = [box(200, 100), box(800, 100)];
    arrange(boxes);
    expect(boxes.map((item) => [item.shown, item.side])).toEqual([[true, -1], [true, 1]]);
  });

  it("turns a name inwards when it would leave the picture", () => {
    const boxes = [box(960, 100)];
    arrange(boxes);
    expect(boxes[0]).toMatchObject({ shown: true, side: -1 });
  });

  it("gives the space to the more urgent agent", () => {
    // At the edge both can only point inwards.
    const boxes = [box(960, 100), box(960, 108, { urgency: 0 })];
    arrange(boxes);
    expect(boxes[1].shown).toBe(true);
    expect(boxes[0].shown).toBe(false);
  });

  it("never lets names cover each other", () => {
    // A fixed scatter, crowded enough that not every name fits.
    const boxes = Array.from({ length: 40 }, (_, i) => box(100 + ((i * 367) % 800), 60 + ((i * 211) % 420), { urgency: i % 4 }));
    arrange(boxes);
    const shown = boxes.filter((item) => item.shown);
    expect(shown.length).toBeGreaterThan(5);
    shown.forEach((a, i) => shown.slice(i + 1).forEach((b) => {
      const [from, to] = span(a), [start, end] = span(b);
      expect(from < end && to > start && Math.abs(a.y - b.y) < a.height).toBe(false);
    }));
  });

  it("does not flicker when two names touch and part again", () => {
    const still = box(700, 100, { urgency: 0 });
    const passing = box(700, 118);
    const seen = [20, 19, 18, 17, 16, 17, 18, 19, 20].map((gap) => {
      passing.y = still.y + gap;
      arrange([still, passing]);
      return passing.shown;
    });
    expect(seen.filter((shown, i) => i > 0 && shown !== seen[i - 1]).length).toBeLessThanOrEqual(1);
  });
});
