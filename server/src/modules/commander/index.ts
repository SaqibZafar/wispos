import { randomBytes, randomUUID } from "node:crypto";
import path from "node:path";
import type { Router } from "express";
import { COMMANDER_PERSONA_NAMES, type CommanderFile } from "@paperclipai/shared";
import { runActingThrough } from "../../services/acting-through.js";
import { Commander } from "./application/commander.js";
import { createClaudeEngine } from "./adapters/claude-engine.js";
import { createCodexEngine } from "./adapters/codex-engine.js";
import { createConversationLog } from "./adapters/conversation-log.js";
import { createFileStore } from "./adapters/file-store.js";
import { createOperatorApi } from "./adapters/operator-api.js";
import { createSettingsStore } from "./adapters/settings-store.js";
import { createSituation } from "./adapters/situation.js";
import { commanderTools } from "./adapters/tools/index.js";

/** The commander's folder below the instance root, for the full backup too. */
export const commanderFolder = (instanceRoot: string) => path.join(instanceRoot, "commander");

/**
 * The one commander of this server. `api` is the API router, which the
 * commander calls as the operator; `toolsUrl` is where its engine reaches
 * `commanderMcpRoutes`.
 */
export function createCommander(options: {
  instanceRoot: string;
  api: Router;
  parentLocals: Record<string, unknown>;
  openApi: () => unknown;
  toolsUrl: string;
  /** Writes a change of one of its files into the activity, in the name of whoever `actingThrough` says. */
  logFileChange: (file: CommanderFile) => Promise<void>;
  warn: (details: Record<string, unknown>, message: string) => void;
}): Commander {
  const root = commanderFolder(options.instanceRoot);
  const now = () => new Date();
  return new Commander({
    engines: [createClaudeEngine(), createCodexEngine()],
    files: createFileStore({ root, now }),
    settings: createSettingsStore(path.join(root, "settings.json")),
    log: createConversationLog(path.join(root, "conversation"), now),
    api: {
      wisp: createOperatorApi(options.api, options.parentLocals, COMMANDER_PERSONA_NAMES.wisp),
      ultron: createOperatorApi(options.api, options.parentLocals, COMMANDER_PERSONA_NAMES.ultron),
    },
    tools: commanderTools(options.openApi),
    situation: createSituation(),
    folder: path.join(root, "work"),
    toolsUrl: options.toolsUrl,
    now,
    newId: randomUUID,
    newToken: () => randomBytes(32).toString("base64url"),
    logOwnChange: (persona, file) => runActingThrough(COMMANDER_PERSONA_NAMES[persona], () => options.logFileChange(file)),
    warn: options.warn,
  });
}

export { commanderMcpRoutes, COMMANDER_MCP_PATH } from "./adapters/mcp-endpoint.js";
export { Commander, CommanderBusy, CommanderClosed, CommanderConflict, CommanderNotFound } from "./application/commander.js";
export { FileConflict, FileRefused } from "./application/ports.js";
