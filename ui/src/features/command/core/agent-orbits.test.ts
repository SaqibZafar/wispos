import { describe, expect, it } from "vitest";
import { AgentOrbits, MAX_AGENTS, visibleAgents } from "./agent-orbits";
import type { AgentStatus, RendererAgent } from "./protocol";

const crew = (count: number, status: AgentStatus = "idle"): RendererAgent[] =>
  Array.from({ length: count }, (_, i) => ({ id: `agent-${i}`, status }));

const run = (orbits: AgentOrbits, seconds: number, hover = -1) => {
  for (let i = 0; i < seconds * 60; i++) orbits.step(1 / 60, 1 / 60, hover, 1);
};
const places = (orbits: AgentOrbits) => orbits.nodes.map(({ x, y }) => [x, y] as const);
const farthest = (before: ReturnType<typeof places>, after: ReturnType<typeof places>) =>
  Math.max(...before.map(([x, y], i) => Math.hypot(after[i][0] - x, after[i][1] - y)));

describe("visibleAgents", () => {
  it("shows everyone up to the limit", () => {
    expect(visibleAgents(crew(MAX_AGENTS))).toEqual({ shown: crew(MAX_AGENTS), rest: 0 });
  });

  it("keeps the agents that matter most beyond it, in their own order", () => {
    const agents = crew(MAX_AGENTS + 12);
    agents[50] = { id: "failed", status: "error" };
    agents[48] = { id: "busy", status: "running" };
    const { shown, rest } = visibleAgents(agents);
    expect(shown).toHaveLength(MAX_AGENTS);
    expect(rest).toBe(12);
    expect(shown.slice(-2).map((agent) => agent.id)).toEqual(["busy", "failed"]);
  });
});

describe("AgentOrbits", () => {
  it("moves nobody when an agent changes its status or the list is sorted anew", () => {
    const orbits = new AgentOrbits();
    const agents = crew(12);
    orbits.set(agents, 0);
    run(orbits, 6);
    const before = new Map(orbits.nodes.map((node) => [node.id, node.x]));
    orbits.set(agents.map((agent, i) => (i === 4 ? { ...agent, status: "running" as const } : agent)).reverse(), 0);
    run(orbits, 1 / 60);
    for (const node of orbits.nodes) expect(Math.abs(node.x - before.get(node.id)!)).toBeLessThan(0.01);
  });

  it.each([2, 10, 11, 23, MAX_AGENTS])("keeps %i nodes apart all the way round", (count) => {
    const orbits = new AgentOrbits();
    orbits.set(crew(count), 0);
    run(orbits, 5);
    let nearest = Infinity;
    for (let turn = 0; turn < 40; turn++) {
      orbits.step(1 / 60, 5.2, -1, 1);
      const at = places(orbits);
      at.forEach(([x, y], i) => at.slice(i + 1).forEach(([u, v]) => { nearest = Math.min(nearest, Math.hypot(x - u, y - v)); }));
    }
    // About 45 px at 1080p; a node is 26 px wide.
    expect(nearest).toBeGreaterThan(0.21);
  });

  it("holds still while an agent is pointed at, even as it arrives", () => {
    const orbits = new AgentOrbits();
    orbits.set(crew(9), 0);
    run(orbits, 0.3);
    run(orbits, 0.35, 3);
    const before = places(orbits);
    run(orbits, 5, 3);
    expect(farthest(before, places(orbits))).toBeLessThan(0.02);
    expect(orbits.nodes[3].presence).toBeGreaterThan(0.95);
    run(orbits, 5);
    expect(farthest(before, places(orbits))).toBeGreaterThan(0.1);
  });
});
