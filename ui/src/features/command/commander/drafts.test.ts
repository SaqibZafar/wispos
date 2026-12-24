// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import type { CommanderFile } from "@paperclipai/shared";
import type { WisposDesktopBridge } from "../contract";
import { setDraft } from "./drafts";

const BASE: CommanderFile = { id: "memory", path: "MEMORY.md", content: "# Memory", hash: "memory-1", isOriginal: true, updatedAt: null };

const closing = () => {
  const unload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(unload);
  return unload.defaultPrevented;
};

afterEach(() => {
  setDraft("memory", undefined);
  delete window.wisposDesktop;
});

describe("unsaved text of the commander's files", () => {
  it("asks before the window closes in a browser and in the desktop app", () => {
    setDraft("memory", { content: "# Memory\nAda", base: BASE });
    expect(closing()).toBe(true);
    setDraft("memory", undefined);
    expect(closing()).toBe(false);

    window.wisposDesktop = { version: 1, window: {} } as WisposDesktopBridge;
    setDraft("memory", { content: "# Memory\nAda", base: BASE });
    expect(closing()).toBe(true);
  });

  it("lets a desktop app older than 0.5 close: it cannot ask, so it would only refuse to close without a word", () => {
    window.wisposDesktop = { version: 1 } as WisposDesktopBridge;
    setDraft("memory", { content: "# Memory\nAda", base: BASE });
    expect(closing()).toBe(false);
  });
});
