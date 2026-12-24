import { isCommanderExchangeOver, type CommanderEngine, type CommanderExchange } from "@paperclipai/shared";

/** One line of a month of the log. */
export type LogEntry = { exchange: CommanderExchange; engine?: CommanderEngine } | { fresh: string };

export interface LoggedExchange {
  exchange: CommanderExchange;
  /** The line it ended on, or the one it started on when it never ended: the order of the log. */
  position: number;
}

export interface LogMonth {
  /** In the order they ended. */
  exchanges: LoggedExchange[];
  /** The line of the last fresh start in this month, or -1. */
  freshAt: number;
}

/**
 * Reads a month of the log. Each line holds the whole exchange as it was then,
 * so the last line of an exchange wins. One that never ended was cut off by
 * the server stopping; a line that a crash cut in half is skipped.
 */
export function readLogMonth(text: string): LogMonth {
  const seen = new Map<string, { exchange: CommanderExchange; engine?: CommanderEngine; startedAt: number; endedAt: number | null }>();
  let freshAt = -1;
  text.split("\n").forEach((raw, index) => {
    const line = raw.trim();
    if (!line) return;
    let entry: Partial<{ exchange: CommanderExchange; engine: CommanderEngine; fresh: string }>;
    try {
      entry = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof entry?.fresh === "string") {
      freshAt = index;
      return;
    }
    const exchange = entry?.exchange;
    if (!exchange || typeof exchange.id !== "string" || typeof exchange.status !== "string") return;
    const known = seen.get(exchange.id);
    seen.set(exchange.id, {
      exchange,
      engine: entry.engine ?? known?.engine,
      startedAt: known?.startedAt ?? index,
      endedAt: known?.endedAt ?? (isCommanderExchangeOver(exchange.status) ? index : null),
    });
  });
  const exchanges = [...seen.values()]
    .map(({ exchange, engine, startedAt, endedAt }) => ({
      exchange: withoutOpenActions(endedAt === null ? interrupted(exchange, engine ?? "claude") : exchange),
      position: endedAt ?? startedAt,
    }))
    .sort((a, b) => a.position - b.position);
  return { exchanges, freshAt };
}

/** Only the running server can carry out an action, so one that the log still shows waiting was dropped. */
function withoutOpenActions(exchange: CommanderExchange): CommanderExchange {
  if (exchange.confirmations.every((confirmation) => confirmation.decision !== null)) return exchange;
  return { ...exchange, confirmations: exchange.confirmations.map((confirmation) => ({ ...confirmation, decision: confirmation.decision ?? "lapsed" })) };
}

function interrupted(exchange: CommanderExchange, engine: CommanderEngine): CommanderExchange {
  return {
    ...exchange,
    status: "failed",
    failure: { code: "interrupted", engine, message: "WispOS stopped before this answer was complete.", retryAt: null },
  };
}

/** Every word, in the question or the answer, case and accents aside. */
export function matchesWords(exchange: CommanderExchange, words: string): boolean {
  const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const haystack = fold(`${exchange.question ?? ""}\n${exchange.answer}`);
  return fold(words).split(/\s+/).filter(Boolean).every((word) => haystack.includes(word));
}
