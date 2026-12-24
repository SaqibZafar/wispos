import type { CommanderFileId, CommanderFileVersionSource } from "@paperclipai/shared";

/** Where each file lives below the commander's folder. */
export const COMMANDER_FILE_PATHS: Record<CommanderFileId, string> = {
  "soul-wisp": "wisp/SOUL.md",
  "soul-ultron": "ultron/SOUL.md",
  agents: "AGENTS.md",
  memory: "MEMORY.md",
};

export const KEPT_VERSIONS = 200;

const SOURCES: readonly CommanderFileVersionSource[] = ["original", "editor", "disk", "commander", "restored"];

/** What an editor adds without anybody changing a word: a byte order mark and Windows line ends. */
export const normalizeText = (text: string) => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");

export const isBlank = (text: string) => text.trim() === "";

/** A version's name sorts by time, so the history needs no index. */
export function versionName(savedAt: Date, source: CommanderFileVersionSource, suffix: string): string {
  return `${String(savedAt.getTime()).padStart(15, "0")}-${source}-${suffix}`;
}

export function parseVersionName(name: string): { savedAt: Date; source: CommanderFileVersionSource } | null {
  const match = /^(\d{15})-([a-z]+)-[a-z0-9]+$/.exec(name);
  const source = match?.[2] as CommanderFileVersionSource | undefined;
  if (!match || !source || !SOURCES.includes(source)) return null;
  return { savedAt: new Date(Number(match[1])), source };
}
