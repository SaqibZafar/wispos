import type { CommanderTool } from "../../application/ports.js";
import { memoryTools } from "./memory.js";
import { operationTools } from "./operations.js";
import { readingTools } from "./reading.js";
import { screenTools } from "./screen.js";
import { workingTools } from "./working.js";

/** `openApi`: the description of this server's own API, for the tools that find and call any operation. */
export function commanderTools(openApi: () => unknown): CommanderTool[] {
  return [...readingTools, ...workingTools, ...screenTools, ...memoryTools, ...operationTools(openApi)];
}
