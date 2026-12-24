import { z } from "zod";
import { COMMANDER_PERSONA_NAMES } from "@paperclipai/shared";
import { type CommanderFileStore, type CommanderTool, FileConflict, FileRefused, ToolProblem } from "../../application/ports.js";
import { cut, isoDate, text } from "./directory.js";
import { closeness } from "./match.js";

const SECRET = [
  /\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}/, /\bgh[pousr]_[A-Za-z0-9]{20,}/, /\bxox[abprs]-[A-Za-z0-9-]{10,}/, /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./,
  /\b(password|passwd|passcode|api[ _-]?key)\b\s*(is|[:=])\s*\S+/i, /\b(secret|token)\s*[:=]\s*\S+/i,
  // A long run of letters and digits without spaces or dashes: a key, a hash or a token.
  /(?=[A-Za-z0-9+/=]*\d)(?=[A-Za-z0-9+/=]*[A-Za-z])[A-Za-z0-9+/=]{32,}/,
];

/** Changes MEMORY.md as `change` says (null: no change); when somebody saved it in the meantime, once more on what they saved. */
async function changeMemory(files: CommanderFileStore, change: (content: string) => string | null): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    const file = await files.read("memory");
    const content = change(file.content);
    if (content === null) return;
    try {
      await files.write("memory", content, file.hash, "commander");
      return;
    } catch (error) {
      if (error instanceof FileConflict && attempt === 0) continue;
      if (error instanceof FileRefused || error instanceof FileConflict) throw new ToolProblem(`The memory was not changed: ${error.message}`);
      throw error;
    }
  }
}

const isEntry = (line: string) => /^\s*[-*]\s+\S/.test(line);
const entryText = (line: string) => line.replace(/^\s*[-*]\s+/, "").trim();

export const memoryTools: CommanderTool[] = [
  {
    name: "remember", readOnly: false,
    description: "Write one line into your memory (MEMORY.md), for what should outlive this conversation: a standing order, a preference, a name, a decision the operator wants kept. Never a password, key or token.",
    schema: z.object({ line: z.string().trim().min(1).max(500) }).strict(),
    label: () => "Writing it down",
    async run(args, { files }) {
      const line = String(args.line).replace(/\s+/g, " ");
      if (SECRET.some((pattern) => pattern.test(line))) throw new ToolProblem("That looks like a password, key or token. Secrets are never written into the memory; they belong in the organization's secrets.");
      let known = false;
      await changeMemory(files, (content) => {
        known = content.split(/\r?\n/).some((existing) => isEntry(existing) && entryText(existing).toLowerCase() === line.toLowerCase());
        if (known) return null;
        const newline = content.includes("\r\n") ? "\r\n" : "\n";
        const kept = content.replace(/\s+$/, "");
        // The first entry gets a blank line after the text above it; the next ones follow it directly.
        return `${kept}${newline}${isEntry(kept.split(/\r?\n/).pop() ?? "") ? "" : newline}- ${line}${newline}`;
      });
      return known ? { remembered: line, note: "This was in the memory already." } : { remembered: line };
    },
  },
  {
    name: "forget", readOnly: false,
    description: "Remove one line from your memory (MEMORY.md), named by words of it.",
    schema: z.object({ words: z.string().trim().min(1).max(300) }).strict(),
    label: () => "Crossing it out",
    async run(args, { files }) {
      const words = String(args.words);
      let removed = "";
      await changeMemory(files, (content) => {
        const lines = content.split(/\r?\n/);
        const matches = lines.filter((line) => isEntry(line) && closeness(words, entryText(line)) !== null);
        if (!matches.length) throw new ToolProblem(`No line of the memory fits "${words}".`);
        if (matches.length > 1) throw new ToolProblem(`More than one line fits "${words}": ${matches.map(entryText).map((line) => `"${line}"`).join("; ")}. Ask which one.`);
        removed = entryText(matches[0]!);
        return lines.filter((line) => line !== matches[0]).join(content.includes("\r\n") ? "\r\n" : "\n");
      });
      return { forgot: removed };
    },
  },
  {
    name: "search_conversation", readOnly: true,
    description: "Search what you and the operator said before, also in earlier sessions, by words. The newest first.",
    schema: z.object({ words: z.string().trim().min(1).max(300), limit: z.number().int().min(1).max(10).default(5) }).strict(),
    label: () => "Looking back in our conversation",
    async run(args, { log }) {
      const found = await log.search(String(args.words), Number(args.limit));
      return {
        exchanges: found.map((exchange) => ({
          at: isoDate(exchange.startedAt), answeredAs: COMMANDER_PERSONA_NAMES[exchange.persona],
          operatorSaid: cut(exchange.question, 400), answer: cut(exchange.answer, 600) ?? text(exchange.failure?.message),
        })),
      };
    },
  },
];
