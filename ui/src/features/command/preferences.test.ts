// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isAccountStorageKey } from "@/lib/account-browser-data";
import { DEVICE_STORAGE_KEYS } from "@/lib/device-storage";
import type { WisposDesktopBridge } from "./contract";
import { DEFAULT_COMMAND_PREFERENCES, parseCommandPreferences } from "./preferences";

const KEY = DEVICE_STORAGE_KEYS.commandInterface;
const START_KEY = `${KEY}.start-id`;

describe("saved preferences", () => {
  it("make an assistant saved under its old name Wisp", () => {
    expect(parseCommandPreferences(JSON.stringify({ persona: "jarvis" })).persona).toBe("wisp");
    expect(parseCommandPreferences(JSON.stringify({ persona: "ultron" })).persona).toBe("ultron");
  });

  it("fall back to the defaults when they cannot be read", () => {
    expect(parseCommandPreferences(null)).toEqual(DEFAULT_COMMAND_PREFERENCES);
    expect(parseCommandPreferences("{")).toEqual(DEFAULT_COMMAND_PREFERENCES);
    expect(parseCommandPreferences(JSON.stringify({ interfaceMode: "jarvis", quality: 3 }))).toEqual(DEFAULT_COMMAND_PREFERENCES);
  });
});

// The script in index.html that dresses the page before the first paint, run as the browser runs it.
const bootScript = (() => {
  const html = readFileSync(path.resolve(import.meta.dirname, "../../../index.html"), "utf8");
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(([, body]) => body).find((body) => body.includes(KEY));
  if (!script) throw new Error("index.html has no script for the command interface");
  return script;
})();

function boot({ saved, startId, lastStartId }: { saved?: object; startId?: string; lastStartId?: string } = {}) {
  if (saved) localStorage.setItem(KEY, JSON.stringify(saved));
  if (lastStartId) localStorage.setItem(START_KEY, lastStartId);
  if (startId) window.wisposDesktop = { version: 1, startId } as WisposDesktopBridge;
  new Function(bootScript)();
  return {
    saved: JSON.parse(localStorage.getItem(KEY) ?? "null") as Record<string, unknown> | null,
    look: document.documentElement.dataset.command ?? null,
    lastStartId: localStorage.getItem(START_KEY),
  };
}

describe("the first paint", () => {
  beforeEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset.command;
    delete window.wisposDesktop;
  });
  afterEach(() => {
    delete window.wisposDesktop;
  });

  it("opens the command view after the desktop app starts again, however it was left", () => {
    const { saved, look, lastStartId } = boot({ saved: { interfaceMode: "classic", persona: "ultron", volume: 0.4 }, startId: "start-2", lastStartId: "start-1" });
    expect(saved).toEqual({ interfaceMode: "command", persona: "ultron", volume: 0.4 });
    expect(look).toBe("ultron");
    expect(lastStartId).toBe("start-2");
  });

  it("keeps the classic view after a reload, or in another window of the same start", () => {
    const { saved, look } = boot({ saved: { interfaceMode: "classic" }, startId: "start-1", lastStartId: "start-1" });
    expect(saved).toEqual({ interfaceMode: "classic" });
    expect(look).toBeNull();
  });

  it("keeps the classic view in a browser and in a desktop app before 0.5", () => {
    expect(boot({ saved: { interfaceMode: "classic" } })).toMatchObject({ saved: { interfaceMode: "classic" }, look: null, lastStartId: null });
    window.wisposDesktop = { version: 1 } as WisposDesktopBridge;
    expect(boot()).toMatchObject({ saved: { interfaceMode: "classic" }, look: null, lastStartId: null });
  });

  it("remembers the first start without saving preferences nobody chose", () => {
    expect(boot({ startId: "start-1" })).toEqual({ saved: null, look: "wisp", lastStartId: "start-1" });
  });

  it("shows Wisp for an assistant saved under its old name", () => {
    expect(boot({ saved: { persona: "jarvis" }, startId: "start-1" }).look).toBe("wisp");
  });

  it("keeps the id of the last start when the person signs out", () => {
    expect(isAccountStorageKey(START_KEY)).toBe(false);
  });
});
