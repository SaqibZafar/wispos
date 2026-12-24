import { readFile } from "node:fs/promises";
import { z } from "zod";
import { COMMANDER_ENGINES, COMMANDER_LEVELS, DEFAULT_COMMANDER_SETTINGS, type CommanderSettings } from "@paperclipai/shared";
import type { CommanderSettingsStore } from "../application/ports.js";
import { writeFileAtomically } from "./atomic-file.js";

const settingsSchema = z.object({
  engine: z.enum(COMMANDER_ENGINES).catch(DEFAULT_COMMANDER_SETTINGS.engine),
  level: z.enum(COMMANDER_LEVELS).catch(DEFAULT_COMMANDER_SETTINGS.level),
});

/** `settings.json`: a person may edit it too, so whatever cannot be read falls back to the default. */
export function createSettingsStore(file: string): CommanderSettingsStore {
  return {
    async read() {
      const text = await readFile(file, "utf8").catch(() => null);
      let value: unknown = {};
      try {
        value = text === null ? {} : JSON.parse(text.replace(/^\uFEFF/, ""));
      } catch {
        // an unreadable file reads as the defaults
      }
      const parsed = settingsSchema.safeParse(value);
      return parsed.success ? parsed.data : { ...DEFAULT_COMMANDER_SETTINGS };
    },
    async write(settings: CommanderSettings) {
      await writeFileAtomically(file, `${JSON.stringify(settings, null, 2)}\n`);
    },
  };
}
