import type { AgentStatus, RendererAgent } from "./protocol";

/** Agents drawn one by one. The rest are shown as a single bundle. */
export const MAX_AGENTS = 40;

/** Lower comes first when there is not room for everyone. */
export const URGENCY: Record<AgentStatus, number> = { error: 0, running: 1, paused: 2, idle: 3 };

/** The agents worth a node of their own, in their original order. */
export function visibleAgents<T extends RendererAgent>(agents: readonly T[]): { shown: readonly T[]; rest: number } {
  if (agents.length <= MAX_AGENTS) return { shown: agents, rest: 0 };
  const chosen = new Set(
    agents.map((agent, i) => ({ agent, i }))
      .sort((a, b) => URGENCY[a.agent.status] - URGENCY[b.agent.status] || a.i - b.i)
      .slice(0, MAX_AGENTS)
      .map(({ agent }) => agent),
  );
  return { shown: agents.filter((agent) => chosen.has(agent)), rest: agents.length - MAX_AGENTS };
}

interface Orbit { radius: number; stretch: number; incline: number; azimuth: number }

const RAD = Math.PI / 180;
const TAU = Math.PI * 2;

/** rad/s. Shared by all orbits: neighbours keep their distance for good. */
const PACE = 0.03;

/** World units; the core has radius 1. Wide ellipses that lean the same way, like one system. */
export const ORBITS: readonly Orbit[] = [
  { radius: 1.92, stretch: 1.13, incline: 17 * RAD, azimuth: -5 * RAD },
  { radius: 2.04, stretch: 1.24, incline: 17 * RAD, azimuth: 3 * RAD },
  { radius: 2.16, stretch: 1.36, incline: 17 * RAD, azimuth: -2 * RAD },
];
export const WIDEST = ORBITS[2].radius * ORBITS[2].stretch;

/** Which orbit each of `total` nodes takes, going round once. */
export function orbitOf(index: number, total: number): number {
  if (total <= 10) return 1;
  if (total <= 22) return index % 2 === 0 ? 0 : 2;
  return [0, 2, 1][index % 3];
}

export interface OrbitNode {
  id: string;
  status: AgentStatus;
  /** Stands for every agent beyond the limit. */
  bundle: boolean;
  /** 0..1, fades in on arrival. */
  presence: number;
  random: number;
  x: number;
  y: number;
  z: number;
  /** Smoothed status weights, so a change of status is a blend. */
  running: number;
  paused: number;
  error: number;
  idle: number;
  hover: number;
  orbit: number;
  slot: number;
  radius: number;
  stretch: number;
  incline: number;
  azimuth: number;
  /** Offset from the orbit's own turning angle. */
  offset: number;
}

const BUNDLE = "\u0000bundle";

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/** Shortest way round from `from` to `to`. */
const arc = (from: number, to: number) => {
  const d = (to - from) % TAU;
  return d > Math.PI ? d - TAU : d < -Math.PI ? d + TAU : d;
};

/** Keeps every agent on a steady slot while others come, go and change status. */
export class AgentOrbits {
  /** In the order of the latest list; the bundle, if any, is last. */
  nodes: OrbitNode[] = [];
  turn = 0.35;
  private pace = 1;
  private readonly known = new Map<string, OrbitNode>();
  private order: OrbitNode[] = [];

  set(agents: readonly RendererAgent[], rest: number) {
    const list = rest > 0 ? [...agents, { id: BUNDLE, status: "idle" as const }] : agents;
    const present = new Set(list.map((agent) => agent.id));
    this.order = this.order.filter((node) => present.has(node.id));
    for (const id of [...this.known.keys()]) if (!present.has(id)) this.known.delete(id);
    const fresh: OrbitNode[] = [];
    this.nodes = list.map((agent) => {
      let node = this.known.get(agent.id);
      if (!node) {
        node = createNode(agent);
        this.known.set(agent.id, node);
        this.order.push(node);
        fresh.push(node);
      }
      node.status = agent.status;
      return node;
    });
    this.order.forEach((node, i) => {
      node.orbit = orbitOf(i, this.order.length);
      node.slot = (i / this.order.length) * TAU;
    });
    for (const node of fresh) {
      const { radius, stretch, incline, azimuth } = ORBITS[node.orbit];
      Object.assign(node, { radius: radius * 0.8, stretch, incline, azimuth, offset: node.slot });
    }
  }

  /** `travel` is the time the whole system turns for; it slows with the mood of the core. */
  step(dt: number, travel: number, hover: number, fit: number) {
    // Everything waits while one is pointed at, or it would drift away from under the pointer.
    this.pace += ((hover < 0 ? 1 : 0) - this.pace) * (1 - Math.exp(-dt * 14));
    this.turn = (this.turn + PACE * travel * this.pace) % TAU;
    const settle = 1 - Math.exp(-dt * 2.6);
    const glide = settle * this.pace;
    const blend = 1 - Math.exp(-dt * 7);
    for (let i = 0; i < this.nodes.length; i++) {
      const node = this.nodes[i];
      const orbit = ORBITS[node.orbit];
      node.radius += (orbit.radius * fit - node.radius) * glide;
      node.stretch += (orbit.stretch - node.stretch) * glide;
      node.incline += (orbit.incline - node.incline) * glide;
      node.azimuth += (orbit.azimuth - node.azimuth) * glide;
      node.offset += arc(node.offset, node.slot) * glide;
      node.presence += (1 - node.presence) * settle;
      node.running += ((node.status === "running" ? 1 : 0) - node.running) * blend;
      node.paused += ((node.status === "paused" ? 1 : 0) - node.paused) * blend;
      node.error += ((node.status === "error" ? 1 : 0) - node.error) * blend;
      node.idle += ((node.status === "idle" ? 1 : 0) - node.idle) * blend;
      node.hover += ((hover === i ? 1 : 0) - node.hover) * (1 - Math.exp(-dt * 14));
      onOrbit(node, node.radius, node.stretch, node.incline, node.azimuth, this.turn + node.offset);
    }
  }
}

/** Writes a point of a leaning ellipse into `out`. The lower half swings to the viewer. */
export function onOrbit(
  out: { x: number; y: number; z: number }, radius: number, stretch: number, incline: number, azimuth: number, angle: number,
) {
  const ct = Math.cos(incline), st = Math.sin(incline), cp = Math.cos(azimuth), sp = Math.sin(azimuth);
  const c = Math.cos(angle) * radius * stretch, s = Math.sin(angle) * radius;
  // Turned about the in-plane axis (cos azimuth, sin azimuth).
  const along = c * cp + s * sp;
  out.x = c * ct + cp * along * (1 - ct);
  out.y = s * ct + sp * along * (1 - ct);
  out.z = (c * sp - s * cp) * st;
}

function createNode({ id, status }: RendererAgent): OrbitNode {
  const flag = (name: AgentStatus) => (status === name ? 1 : 0);
  return {
    id, status, bundle: id === BUNDLE, presence: 0, random: hash(id), x: 0, y: 0, z: 0,
    running: flag("running"), paused: flag("paused"), error: flag("error"), idle: flag("idle"),
    hover: 0, orbit: 1, slot: 0, radius: 1, stretch: 1, incline: 0, azimuth: 0, offset: 0,
  };
}
