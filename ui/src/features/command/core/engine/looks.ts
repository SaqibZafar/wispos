import type { CoreState, PersonaId } from "../../contract";

/**
 * What the core looks like in each state, as plain numbers. Every value is
 * followed by a critically damped spring, so a state can be interrupted at any
 * moment without a jump in value or speed.
 */
export interface Look {
  /** Brightness of the particle body. */
  energy: number;
  /** Speed of the folding motion. */
  flow: number;
  /** Body rotation, rad/s. */
  spin: number;
  /** How deeply the sheets fold. */
  fold: number;
  scale: number;
  /** Iris towards the viewer, 0..1. */
  open: number;
  /** Particles leave the sheets and wind inwards, 0..1. */
  vortex: number;
  inflow: number;
  /** Latitude lines on the body. */
  scan: number;
  strands: number;
  lattice: number;
  /** Travelling pulse speed; negative runs inwards. */
  pulse: number;
  nucleus: number;
  glow: number;
  rays: number;
  /** Share of the accent colour (gold / amber). */
  accent: number;
  ringGain: number;
  ringSpeed: number;
  /** Rings leave their own tilts for one shared plane, 0..1. */
  ringLock: number;
  ringSpread: number;
  /** The main ring comes apart, 0..1. */
  ringBreak: number;
  /** Ultron's plates: 0 sealed, 1 flung apart. */
  shell: number;
  shellHeat: number;
  /** Energy sent along links to running agents. */
  links: number;
  /** Brightness of the agents with their links and orbits. */
  crew: number;
  beat: number;
  /** Beats per second. */
  beatRate: number;
  /** Share of the alert colour, 0..1. */
  alert: number;
  shake: number;
  grey: number;
}

export type LookKey = keyof Look;

const JARVIS_IDLE: Look = {
  energy: 0.8, flow: 0.55, spin: 0.09, fold: 0.62, scale: 1, open: 0, vortex: 0, inflow: 0.06,
  scan: 0.55, strands: 0.7, lattice: 0.55, pulse: 0.35, nucleus: 0.8, glow: 0.75, rays: 0.35, accent: 0.25,
  ringGain: 0.8, ringSpeed: 0.5, ringLock: 0, ringSpread: 1, ringBreak: 0,
  shell: 0.3, shellHeat: 0.5, links: 0.16, crew: 1, beat: 0.35, beatRate: 0.16, alert: 0, shake: 0, grey: 0,
};

const ULTRON_IDLE: Look = {
  energy: 0.62, flow: 0.5, spin: 0.07, fold: 0.85, scale: 0.95, open: 0, vortex: 0, inflow: 0.06,
  scan: 0.4, strands: 0.75, lattice: 0.45, pulse: 0.4, nucleus: 0.85, glow: 0.8, rays: 0.6, accent: 0.3,
  ringGain: 0.7, ringSpeed: 0.45, ringLock: 0, ringSpread: 1, ringBreak: 0,
  shell: 0.3, shellHeat: 0.7, links: 0.16, crew: 1, beat: 0.6, beatRate: 0.42, alert: 0, shake: 0, grey: 0,
};

const JARVIS: Record<CoreState, Partial<Look>> = {
  offline: {
    energy: 0.2, flow: 0.05, spin: 0.01, fold: 0.4, scale: 0.94, scan: 0.35, strands: 0.12, lattice: 0.12, pulse: 0.03,
    nucleus: 0.16, glow: 0.14, rays: 0, accent: 0.02, ringGain: 0.2, ringSpeed: 0.03, ringLock: 0.5, links: 0, crew: 0.3, beat: 0, grey: 0.72,
  },
  idle: {},
  listening: {
    energy: 0.95, flow: 0.6, spin: 0.05, fold: 0.4, scale: 1.04, open: 1, scan: 1.1, strands: 0.45, lattice: 0.75, pulse: 0.7,
    nucleus: 1.15, glow: 0.7, rays: 0.4, accent: 0.2, ringGain: 1, ringSpeed: 0.35, ringSpread: 1.05, beat: 0.12,
  },
  thinking: {
    energy: 1.15, flow: 1.4, spin: 0.5, fold: 0.7, scale: 1.04, vortex: 1, inflow: 0.26, scan: 0.12, strands: 0.65, lattice: 1.15,
    pulse: -1.9, nucleus: 1.35, glow: 1, rays: 0.75, accent: 0.4, ringGain: 0.85, ringSpeed: 2.4, ringSpread: 0.98, beat: 0.15, beatRate: 0.6,
  },
  working: {
    energy: 0.95, flow: 0.8, spin: 0.2, fold: 0.46, scale: 0.93, scan: 0.95, strands: 0.55, lattice: 0.9, pulse: 1.3,
    nucleus: 1.1, glow: 0.8, rays: 0.5, accent: 0.75, ringGain: 1.25, ringSpeed: 1.4, ringLock: 1, ringSpread: 1.02, links: 1, beat: 0.25, beatRate: 0.5,
  },
  speaking: {
    energy: 1.1, flow: 0.85, spin: 0.12, fold: 0.55, scale: 1.02, scan: 1.15, strands: 0.95, lattice: 0.7, pulse: 0.9,
    nucleus: 1.2, glow: 0.95, rays: 0.6, accent: 0.3, ringGain: 0.95, ringSpeed: 0.55, beat: 0.1,
  },
  alert: {
    energy: 0.42, flow: 1.1, spin: 0.1, fold: 0.85, scale: 0.9, scan: 0.25, strands: 0.4, lattice: 0.9, pulse: 1.8,
    nucleus: 1.35, glow: 0.9, rays: 0.7, accent: 0, ringGain: 1.0, ringSpeed: 0.3, ringBreak: 1, beat: 1, beatRate: 1.05, alert: 1, shake: 0.35,
  },
};

const ULTRON: Record<CoreState, Partial<Look>> = {
  offline: {
    energy: 0.16, flow: 0.04, spin: 0.01, fold: 0.6, scale: 0.86, scan: 0.12, strands: 0.08, lattice: 0.1, pulse: 0.03,
    nucleus: 0.16, glow: 0.16, rays: 0.06, accent: 0.03, ringGain: 0.18, ringSpeed: 0.03, shell: 0.02, shellHeat: 0.12, links: 0, crew: 0.3, beat: 0.05, beatRate: 0.2, grey: 0.2,
  },
  idle: {},
  listening: {
    energy: 0.95, flow: 0.55, spin: 0.04, fold: 0.6, scale: 1, open: 0.8, scan: 0.75, strands: 0.55, lattice: 0.75, pulse: 0.8,
    nucleus: 1.2, glow: 0.8, rays: 0.75, ringGain: 0.85, ringSpeed: 0.3, ringSpread: 1.05, shell: 0.66, shellHeat: 0.8, beat: 0.2,
  },
  thinking: {
    energy: 1.2, flow: 1.5, spin: 0.6, fold: 0.95, scale: 1, vortex: 1, inflow: 0.32, scan: 0.1, strands: 0.8, lattice: 1.1,
    pulse: -2.2, nucleus: 1.4, glow: 1.05, rays: 1, accent: 0.45, ringGain: 0.8, ringSpeed: 2.2, shell: 0.42, shellHeat: 0.95, beat: 0.4, beatRate: 1.1,
  },
  working: {
    energy: 1, flow: 0.9, spin: 0.22, fold: 0.8, scale: 0.9, scan: 0.6, strands: 0.7, lattice: 0.85, pulse: 1.5,
    nucleus: 1.2, glow: 0.9, rays: 0.95, accent: 0.8, ringGain: 1.15, ringSpeed: 1.3, ringLock: 1, shell: 0.12, shellHeat: 1.15, links: 1, beat: 0.6, beatRate: 0.8,
  },
  speaking: {
    energy: 1.1, flow: 0.9, spin: 0.1, fold: 0.85, scale: 0.98, scan: 0.8, strands: 1.05, lattice: 0.7, pulse: 1,
    nucleus: 1.25, glow: 1, rays: 0.95, accent: 0.4, ringGain: 0.85, ringSpeed: 0.5, shell: 0.36, shellHeat: 0.9, beat: 0.15,
  },
  alert: {
    energy: 0.3, flow: 1.6, spin: 0.14, fold: 1.1, scale: 0.84, scan: 0, strands: 0.45, lattice: 0.7, pulse: 2.2,
    nucleus: 1.6, glow: 0.9, rays: 1.1, accent: 0.5, ringGain: 1.0, ringSpeed: 0.25, ringBreak: 1, shell: 1, shellHeat: 0.8, beat: 1, beatRate: 1.25, alert: 1, shake: 0.6,
  },
};

/** Seconds the spring takes to settle most of the way; the rest use 0.42. */
const SETTLE: Partial<Record<LookKey, number>> = {
  energy: 0.3, nucleus: 0.26, open: 0.46, vortex: 0.62, ringLock: 0.7, ringBreak: 0.24, shell: 0.5,
  alert: 0.22, shake: 0.2, beat: 0.3, ringSpeed: 0.55, spin: 0.55, scale: 0.4,
};

export const LOOK_KEYS = Object.keys(JARVIS_IDLE) as LookKey[];
export const PERSONA_MORPH_SECONDS = 1.2;

export function lookFor(persona: PersonaId, state: CoreState): Look {
  return persona === "jarvis" ? { ...JARVIS_IDLE, ...JARVIS[state] } : { ...ULTRON_IDLE, ...ULTRON[state] };
}

export const smootherstep = (x: number) => x * x * x * (x * (x * 6 - 15) + 10);

export class LookBlender {
  readonly value: Look;
  /** Linear 0 (Jarvis) .. 1 (Ultron). Shaders stagger it per element. */
  morph: number;
  /** Eased `morph`, for things that change as one. */
  ease: number;
  private readonly speed: Look;
  private readonly tables: Record<PersonaId, Record<CoreState, Look>>;
  private state: CoreState;
  private target: 0 | 1;

  constructor(persona: PersonaId, state: CoreState) {
    const table = (id: PersonaId) => Object.fromEntries(
      (Object.keys(JARVIS) as CoreState[]).map((key) => [key, lookFor(id, key)]),
    ) as Record<CoreState, Look>;
    this.tables = { jarvis: table("jarvis"), ultron: table("ultron") };
    this.state = state;
    this.target = persona === "ultron" ? 1 : 0;
    this.morph = this.target;
    this.ease = this.target;
    this.value = { ...this.tables[persona][state] };
    this.speed = Object.fromEntries(LOOK_KEYS.map((key) => [key, 0])) as unknown as Look;
  }

  set(persona: PersonaId, state: CoreState) {
    this.target = persona === "ultron" ? 1 : 0;
    this.state = state;
  }

  /** True while something is still visibly moving towards its target. */
  get settling(): boolean {
    if (this.morph !== this.target) return true;
    const goal = this.tables[this.target ? "ultron" : "jarvis"][this.state];
    for (const key of LOOK_KEYS) if (Math.abs(this.value[key] - goal[key]) > 0.01) return true;
    return false;
  }

  step(dt: number) {
    const move = dt / PERSONA_MORPH_SECONDS;
    this.morph = this.target ? Math.min(1, this.morph + move) : Math.max(0, this.morph - move);
    this.ease = smootherstep(this.morph);
    const from = this.tables.jarvis[this.state];
    const to = this.tables.ultron[this.state];
    for (const key of LOOK_KEYS) {
      const goal = from[key] + (to[key] - from[key]) * this.ease;
      // Closed-form critically damped spring: stable for any dt.
      const omega = 3.6 / (SETTLE[key] ?? 0.42);
      const offset = this.value[key] - goal;
      const push = (this.speed[key] + omega * offset) * dt;
      const decay = Math.exp(-omega * dt);
      this.value[key] = goal + (offset + push) * decay;
      this.speed[key] = (this.speed[key] - omega * push) * decay;
    }
  }
}
