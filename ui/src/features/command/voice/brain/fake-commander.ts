import {
  isCommanderExchangeOver, type AskCommander, type CommanderConfirmation, type CommanderEvent, type CommanderExchange, type CommanderState,
  type CommanderStep, type DecideCommanderConfirmations, type PrepareCommander, type UpdateCommanderSettings,
} from "@paperclipai/shared";
import { ApiError } from "@/api/client";
import type { CommanderApi } from "./commander-link";

interface Stream {
  onEvent: (event: CommanderEvent) => void;
  resolve: () => void;
  reject: (error: unknown) => void;
}

const NOW = () => new Date().toISOString();

/** For tests: the commander as the server keeps it, with its exchanges and the streams that follow them. */
export class FakeCommander implements CommanderApi {
  readonly exchanges = new Map<string, CommanderExchange>();
  readonly asked: AskCommander[] = [];
  readonly decided: DecideCommanderConfirmations[] = [];
  readonly stopped: string[] = [];
  readonly prepared: PrepareCommander[] = [];
  readonly changed: UpdateCommanderSettings[] = [];
  /** Every connection that followed an exchange, by its id. */
  readonly follows: string[] = [];
  current: CommanderState = {
    unavailable: null, settings: { engine: "claude", level: "balanced" }, open: [], confirmations: [],
    engines: [
      { engine: "claude", name: "Claude", installed: true, models: { quick: "Haiku 5.5", balanced: "Sonnet 5.5", thorough: "Opus 5.5" } },
      { engine: "codex", name: "Codex", installed: false, models: { quick: "Codex mini", balanced: "Codex", thorough: "Codex high" } },
    ],
  };
  /** No request gets through, as when WispOS is not running. */
  down = false;
  /** How the next questions are refused. */
  refuse: unknown = null;
  /** How the next Stop fails. */
  refuseStop: unknown = null;
  /** How the next decisions are refused. */
  refuseDecision: unknown = null;
  private readonly streams = new Map<string, Stream>();

  state = async () => {
    this.reach();
    return this.current;
  };

  prepare = async (input: PrepareCommander) => {
    this.reach();
    this.prepared.push(input);
  };

  ask = async (input: AskCommander) => {
    this.reach();
    this.asked.push(input);
    if (this.refuse) throw this.refuse;
    return this.exchanges.get(input.id) ?? this.add(input.id, input.text, input.companyId);
  };

  follow = (id: string, onEvent: (event: CommanderEvent) => void, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
    this.follows.push(id);
    if (this.down) return reject(new TypeError("Failed to fetch"));
    const exchange = this.exchanges.get(id);
    if (!exchange) return reject(new ApiError("Not found", 404, { error: "Exchange not found" }));
    onEvent({ type: "exchange", exchange });
    if (isCommanderExchangeOver(exchange.status)) return resolve();
    const stream: Stream = { onEvent, resolve, reject };
    this.streams.set(id, stream);
    signal.addEventListener("abort", () => {
      if (this.streams.get(id) === stream) this.streams.delete(id);
      reject(signal.reason);
    });
  });

  stop = async (id: string) => {
    this.reach();
    this.stopped.push(id);
    if (this.refuseStop) throw this.refuseStop;
    const exchange = this.exchanges.get(id);
    if (!exchange) throw new ApiError("There is no such exchange.", 404, { error: "There is no such exchange." });
    return isCommanderExchangeOver(exchange.status) ? exchange : this.end(id, { status: "stopped" });
  };

  decide = async (input: DecideCommanderConfirmations) => {
    this.reach();
    if (this.refuseDecision) throw this.refuseDecision;
    this.decided.push(input);
    for (const [id, exchange] of this.exchanges) {
      const confirmations = exchange.confirmations.map((item) => input.confirmationIds.includes(item.id) ? { ...item, decision: input.agreed ? "agreed" as const : "refused" as const } : item);
      this.exchanges.set(id, { ...exchange, confirmations });
    }
    this.current = { ...this.current, confirmations: [] };
    return { exchange: input.agreed ? this.add(input.id, null, input.companyId) : null };
  };

  updateSettings = async (input: UpdateCommanderSettings) => {
    this.reach();
    this.changed.push(input);
    this.current = { ...this.current, settings: { ...this.current.settings, ...input } };
    return this.current.settings;
  };

  // ---------------------------------------------------------- the server's side

  add(id: string, question: string | null, companyId: string | null = null): CommanderExchange {
    const exchange: CommanderExchange = {
      id, persona: "wisp", question, answer: "", status: "working", steps: [], confirmations: [], failure: null, companyId, startedAt: NOW(), finishedAt: null,
    };
    this.exchanges.set(id, exchange);
    return exchange;
  }

  /** The newest exchange, which is what a test usually means. */
  get latest(): string {
    return [...this.exchanges.keys()].pop()!;
  }

  write(text: string, id = this.latest) {
    this.update(id, (exchange) => ({ ...exchange, answer: exchange.answer + text }));
    this.streams.get(id)?.onEvent({ type: "text", text });
  }

  step(step: CommanderStep, id = this.latest) {
    this.update(id, (exchange) => ({ ...exchange, steps: [...exchange.steps.filter((item) => item.id !== step.id), step] }));
    this.streams.get(id)?.onEvent({ type: "step", step });
  }

  confirm(confirmation: CommanderConfirmation, id = this.latest) {
    this.update(id, (exchange) => ({ ...exchange, confirmations: [...exchange.confirmations, confirmation] }));
    this.streams.get(id)?.onEvent({ type: "confirmation", confirmation });
  }

  show(path: string, id = this.latest) {
    this.streams.get(id)?.onEvent({ type: "show", path });
  }

  end(id = this.latest, over: Partial<CommanderExchange> = {}): CommanderExchange {
    const exchange = this.update(id, (known) => ({ ...known, status: "done", finishedAt: NOW(), ...over }));
    const stream = this.streams.get(id);
    this.streams.delete(id);
    stream?.onEvent({ type: "exchange", exchange });
    stream?.resolve();
    return exchange;
  }

  /** The connection breaks before the exchange is over. */
  cut(id = this.latest) {
    const stream = this.streams.get(id);
    this.streams.delete(id);
    stream?.reject(new Error("The connection to WispOS broke before the answer was complete."));
  }

  /** The server restarted and knows nothing of what was going on. */
  forget(id = this.latest) {
    this.exchanges.delete(id);
    this.cut(id);
  }

  private update(id: string, change: (exchange: CommanderExchange) => CommanderExchange): CommanderExchange {
    const exchange = change(this.exchanges.get(id)!);
    this.exchanges.set(id, exchange);
    return exchange;
  }

  private reach() {
    if (this.down) throw new TypeError("Failed to fetch");
  }
}
