// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Panel } from "./Panel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/lib/connectivity", () => ({ useConnectivity: () => ({ status: "online" }) }));
vi.mock("@/lib/router", () => ({ Link: () => null }));

let root: Root;
let container: HTMLElement;
const animate = vi.fn();

beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  animate.mockClear();
  Element.prototype.animate = animate as unknown as Element["animate"];
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("news in a panel", () => {
  const render = (news: string | null) => act(() => root.render(<Panel id="tasks" title="Active tasks" side="left" order={0} news={news}><p>Rows</p></Panel>));

  it("lights the panel's own edge, not the first state and not a line to anywhere", () => {
    render(null);
    render("a");
    expect(animate).not.toHaveBeenCalled();
    render("b");
    expect(animate).toHaveBeenCalledTimes(1);
    expect(animate.mock.contexts[0]).toBe(container.querySelector("section.cmd-panel"));
    expect(animate.mock.calls[0]![1]).toMatchObject({ pseudoElement: "::after" });
    expect(container.querySelector("[data-wire], .cmd-panel__node")).toBeNull();
  });
});
