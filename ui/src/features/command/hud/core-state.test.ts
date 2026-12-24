import { describe, expect, it } from "vitest";
import { ALERT_HOLD_MS, alertRemaining, coreState, hasNewBlocking, standstill, toCoreAgents, workingAgentIds, type CoreSignals } from "./core-state";

const NOW = 1_000_000;
const signals = (patch: Partial<CoreSignals> = {}): CoreSignals =>
  ({ connected: true, voicePhase: "idle", stepRunning: false, confirming: false, running: 0, alertAt: null, now: NOW, ...patch });

describe("coreState", () => {
  it("is idle when nothing happens, also before a voice assistant exists", () => {
    expect(coreState(signals())).toBe("idle");
    expect(coreState(signals({ voicePhase: null }))).toBe("idle");
  });

  it("shows work while agents run", () => {
    expect(coreState(signals({ running: 2 }))).toBe("working");
  });

  it("puts an outage above everything", () => {
    expect(coreState(signals({ connected: false, voicePhase: "speaking", running: 3, alertAt: NOW }))).toBe("offline");
  });

  it.each(["listening", "thinking", "speaking"] as const)("lets the %s phase win over alerts and work", (voicePhase) => {
    expect(coreState(signals({ voicePhase, running: 3, alertAt: NOW }))).toBe(voicePhase);
  });

  it("works while the commander carries out a step, also while it thinks", () => {
    expect(coreState(signals({ stepRunning: true }))).toBe("working");
    expect(coreState(signals({ voicePhase: "thinking", stepRunning: true }))).toBe("working");
    expect(coreState(signals({ voicePhase: "speaking", stepRunning: true }))).toBe("speaking");
  });

  it("asks for the operator's word until it is given, except while it speaks the question or listens to the answer", () => {
    expect(coreState(signals({ confirming: true }))).toBe("alert");
    expect(coreState(signals({ confirming: true, stepRunning: true, voicePhase: "thinking" }))).toBe("alert");
    expect(coreState(signals({ confirming: true, voicePhase: "speaking" }))).toBe("speaking");
    expect(coreState(signals({ confirming: true, voicePhase: "listening" }))).toBe("listening");
  });

  it("shows an alert briefly, then returns to the work in progress", () => {
    expect(coreState(signals({ running: 1, alertAt: NOW }))).toBe("alert");
    expect(coreState(signals({ running: 1, alertAt: NOW - ALERT_HOLD_MS + 1 }))).toBe("alert");
    expect(coreState(signals({ running: 1, alertAt: NOW - ALERT_HOLD_MS }))).toBe("working");
    expect(coreState(signals({ alertAt: NOW - ALERT_HOLD_MS }))).toBe("idle");
  });
});

describe("alertRemaining", () => {
  it("counts down to zero and never exceeds the hold, whatever the clocks say", () => {
    expect(alertRemaining(null, NOW)).toBe(0);
    expect(alertRemaining(NOW, NOW)).toBe(ALERT_HOLD_MS);
    expect(alertRemaining(NOW - 1_000, NOW)).toBe(ALERT_HOLD_MS - 1_000);
    expect(alertRemaining(NOW - 60_000, NOW)).toBe(0);
    expect(alertRemaining(NOW + 60_000, NOW)).toBe(ALERT_HOLD_MS);
  });
});

describe("hasNewBlocking", () => {
  it("uses the first look as the baseline", () => {
    expect(hasNewBlocking(null, ["a"])).toBe(false);
    expect(hasNewBlocking(new Set(["a"]), ["a"])).toBe(false);
    expect(hasNewBlocking(new Set(["a"]), [])).toBe(false);
    expect(hasNewBlocking(new Set(["a"]), ["a", "b"])).toBe(true);
    expect(hasNewBlocking(new Set(), ["a"])).toBe(true);
  });
});

describe("standstill", () => {
  const company = (status: "active" | "paused", pauseReason: "emergency_stop" | "budget" | null) => ({ name: "Acme", status, pauseReason });

  it("says why nothing starts, and nothing while the organization may work", () => {
    expect(standstill(company("active", null))).toBeNull();
    expect(standstill(company("paused", "emergency_stop"))).toBe("Acme is stopped. Nothing new starts until you let it work again.");
    expect(standstill(company("paused", "budget"))).toBe("Acme has used up its budget, so nothing new starts.");
  });
});

describe("agents", () => {
  const agent = (id: string, status: string, pauseReason: string | null = null) => ({ id, name: id, status, pauseReason });

  it("counts a started run as work, and a run that waits for a slot as not", () => {
    expect([...workingAgentIds([
      { agentId: "a", status: "running", startedAt: "2026-01-01T00:00:00Z" },
      { agentId: "b", status: "queued", startedAt: null },
      { agentId: "c", status: "queued", startedAt: "2026-01-01T00:00:00Z" },
      { agentId: "d", status: "succeeded", startedAt: "2026-01-01T00:00:00Z" },
    ])]).toEqual(["a", "c"]);
  });

  it("normalises agent status and lets a live run win over an older error or pause", () => {
    expect(toCoreAgents([
      agent("active", "active"), agent("idle", "idle"), agent("running", "running"), agent("paused", "paused"),
      agent("pending", "pending_approval"), agent("error", "error"), agent("recovered", "error"), agent("finishing", "paused"),
    ], [
      { agentId: "recovered", status: "running" },
      { agentId: "finishing", status: "running" },
      { agentId: "idle", status: "queued", startedAt: null },
    ])).toEqual([
      { id: "active", name: "active", status: "idle" },
      { id: "idle", name: "idle", status: "idle" },
      { id: "running", name: "running", status: "running" },
      { id: "paused", name: "paused", status: "paused" },
      { id: "pending", name: "pending", status: "paused" },
      { id: "error", name: "error", status: "error" },
      { id: "recovered", name: "recovered", status: "running" },
      { id: "finishing", name: "finishing", status: "running" },
    ]);
  });

  it("leaves out agents that were let go or are still being set up", () => {
    expect(toCoreAgents([agent("gone", "terminated"), agent("setup", "paused", "setup")], [])).toEqual([]);
  });
});
