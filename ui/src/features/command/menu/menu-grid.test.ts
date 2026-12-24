import { describe, expect, it } from "vitest";
import { nextInDirection, type Box } from "./menu-grid";

const box = (left: number, top: number, width = 200, height = 28): Box => ({ left, top, width, height });

/*
 * Two columns of rows. The first row of the left column has its own chat and
 * pin buttons at its right end; the right column starts lower.
 *
 *   0 Chats        [1 chat][2 pin]     5 General
 *   3 Tasks                            6 Interface
 *   4 Projects                         7 Members
 */
const GRID: Box[] = [
  box(0, 0, 150), box(152, 0, 24), box(178, 0, 24),
  box(0, 30), box(0, 60),
  box(300, 10), box(300, 40), box(300, 70),
];

describe("nextInDirection", () => {
  it("moves up and down inside a column", () => {
    expect(nextInDirection(GRID, 0, "down")).toBe(3);
    expect(nextInDirection(GRID, 3, "down")).toBe(4);
    expect(nextInDirection(GRID, 4, "up")).toBe(3);
    expect(nextInDirection(GRID, 6, "up")).toBe(5);
  });

  it("stays put at the edge of a column", () => {
    expect(nextInDirection(GRID, 4, "down")).toBe(4);
    expect(nextInDirection(GRID, 5, "up")).toBe(5);
    expect(nextInDirection(GRID, 5, "right")).toBe(5);
    expect(nextInDirection(GRID, 3, "left")).toBe(3);
  });

  it("goes to a row's own buttons before the next column", () => {
    expect(nextInDirection(GRID, 0, "right")).toBe(1);
    expect(nextInDirection(GRID, 1, "right")).toBe(2);
    expect(nextInDirection(GRID, 2, "right")).toBe(5);
    expect(nextInDirection(GRID, 2, "left")).toBe(1);
  });

  it("crosses columns to the row level with this one", () => {
    expect(nextInDirection(GRID, 3, "right")).toBe(6);
    expect(nextInDirection(GRID, 4, "right")).toBe(7);
    expect(nextInDirection(GRID, 7, "left")).toBe(4);
    expect(nextInDirection(GRID, 6, "left")).toBe(3);
  });

  it("picks the closest line when none is level", () => {
    const grid = [box(0, 0), box(300, 200), box(300, 400)];
    expect(nextInDirection(grid, 0, "right")).toBe(1);
  });

  it("moves through chips that share a line", () => {
    const chips = [box(0, 0, 80), box(90, 0, 80), box(0, 30, 80), box(90, 30, 80)];
    expect(nextInDirection(chips, 0, "right")).toBe(1);
    expect(nextInDirection(chips, 1, "down")).toBe(3);
    expect(nextInDirection(chips, 3, "left")).toBe(2);
  });

  it("skips entries that are not drawn", () => {
    const grid = [box(0, 0), box(0, 30, 0, 0), box(0, 60)];
    expect(nextInDirection(grid, 0, "down")).toBe(2);
  });
});
