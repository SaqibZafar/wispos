import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSettingsStore } from "./settings-store.js";

describe("the commander's settings", () => {
  let folder: string;
  let file: string;
  beforeEach(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), "commander-settings-"));
    file = path.join(folder, "settings.json");
  });
  afterEach(() => rm(folder, { recursive: true, force: true }));

  it("reads what a Windows editor saved with a byte order mark", async () => {
    await writeFile(file, "\uFEFF{ \"engine\": \"codex\", \"level\": \"quick\" }\r\n");
    expect(await createSettingsStore(file).read()).toEqual({ engine: "codex", level: "quick" });
  });

  it("takes the default for what is missing or cannot be read", async () => {
    const store = createSettingsStore(file);
    expect(await store.read()).toEqual({ engine: "claude", level: "balanced" });
    await writeFile(file, "{ \"engine\": \"abacus\", \"level\": \"quick\" }");
    expect(await store.read()).toEqual({ engine: "claude", level: "quick" });
    await writeFile(file, "{ half");
    expect(await store.read()).toEqual({ engine: "claude", level: "balanced" });
  });
});
