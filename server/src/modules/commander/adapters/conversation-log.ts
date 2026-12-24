import { mkdir, open, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { CommanderExchange } from "@paperclipai/shared";
import { matchesWords, readLogMonth, type LogEntry, type LoggedExchange } from "../domain/conversation.js";
import type { ConversationLog } from "../application/ports.js";

const MONTH_FILE = /^\d{4}-\d{2}\.jsonl$/;

/**
 * The conversation as one JSON line per change, in a file per month. All lines
 * of an exchange go to the month it started in, so a month can be read alone,
 * newest first.
 */
export function createConversationLog(folder: string, now: () => Date): ConversationLog {
  let writing: Promise<unknown> = Promise.resolve();
  const monthFile = (iso: string) => path.join(folder, `${iso.slice(0, 7)}.jsonl`);

  async function write(file: string, entry: LogEntry): Promise<void> {
    await mkdir(folder, { recursive: true });
    // A line that a crash cut off must not swallow the next one.
    const handle = await open(file, "a+");
    try {
      const { size } = await handle.stat();
      const last = Buffer.alloc(1);
      if (size > 0) await handle.read(last, 0, 1, size - 1);
      await handle.appendFile(`${size > 0 && last[0] !== 0x0a ? "\n" : ""}${JSON.stringify(entry)}\n`, "utf8");
    } finally {
      await handle.close();
    }
  }

  function serially(task: () => Promise<void>): Promise<void> {
    const run = writing.then(task, task);
    writing = run.catch(() => undefined);
    return run;
  }

  async function months(): Promise<string[]> {
    const names = await readdir(folder).catch(() => [] as string[]);
    return names.filter((name) => MONTH_FILE.test(name)).sort().reverse();
  }

  async function* newestFirst(): AsyncGenerator<{ exchanges: LoggedExchange[]; freshAt: number }> {
    for (const name of await months()) {
      const text = await readFile(path.join(folder, name), "utf8").catch(() => "");
      const month = readLogMonth(text);
      yield { exchanges: month.exchanges.reverse(), freshAt: month.freshAt };
    }
  }

  return {
    append: (exchange, engine) => serially(() => write(monthFile(exchange.startedAt), { exchange, ...(engine ? { engine } : {}) })),
    startFresh: () => serially(() => write(monthFile(now().toISOString()), { fresh: now().toISOString() })),
    async find(id) {
      let months = 0;
      for await (const month of newestFirst()) {
        const found = month.exchanges.find((entry) => entry.exchange.id === id);
        if (found) return found.exchange;
        if (++months === 2) break;
      }
      return null;
    },
    async page({ before, limit }) {
      const exchanges: CommanderExchange[] = [];
      let passed = before === undefined;
      for await (const month of newestFirst()) {
        for (const { exchange } of month.exchanges) {
          if (!passed) {
            passed = exchange.id === before;
            continue;
          }
          if (exchanges.length === limit) return { exchanges, more: true };
          exchanges.push(exchange);
        }
      }
      return { exchanges, more: false };
    },
    async recent(limit) {
      const exchanges: CommanderExchange[] = [];
      for await (const month of newestFirst()) {
        for (const { exchange, position } of month.exchanges) {
          if (position < month.freshAt || exchanges.length === limit) return exchanges.reverse();
          exchanges.push(exchange);
        }
        if (month.freshAt >= 0) break;
      }
      return exchanges.reverse();
    },
    async search(words, limit) {
      const found: CommanderExchange[] = [];
      for await (const month of newestFirst()) {
        for (const { exchange } of month.exchanges) {
          if (!matchesWords(exchange, words)) continue;
          found.push(exchange);
          if (found.length === limit) return found;
        }
      }
      return found;
    },
  };
}
