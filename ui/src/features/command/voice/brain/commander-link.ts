import type {
  AskCommander, CommanderDecision, CommanderEvent, CommanderExchange, CommanderState, DecideCommanderConfirmations,
} from "@paperclipai/shared";
import { ApiError } from "@/api/client";
import type { commanderApi } from "@/api/commander";

/** What the assistant needs of the commander's API; tests bring their own. */
export type CommanderApi = Pick<typeof commanderApi, "state" | "prepare" | "ask" | "follow" | "stop" | "decide" | "updateSettings">;

export interface CommanderLinkEvents {
  /** All of an exchange as it stands now. */
  onExchange: (exchange: CommanderExchange) => void;
  /** The commander wants the operator to see this page. */
  onShow: (exchangeId: string, path: string) => void;
  /** The server no longer knows this exchange. */
  onLost: (exchangeId: string) => void;
  /** Whether WispOS answers, each time that changes. */
  onReachable: (reachable: boolean) => void;
}

/** The wait before each new attempt; the last one repeats for as long as the view is open. */
const RETRY_MS = [500, 1_000, 2_000, 5_000];
/** The server sends a line at least every 15 s, so a longer silence is a dead connection. */
const SILENCE_MS = 40_000;
/** A blip that the first retry mends is nobody's business. */
const UNREACHABLE_AFTER = 2;

const retryDelay = (failures: number) => RETRY_MS[Math.min(failures, RETRY_MS.length) - 1]!;
/** Worth trying again: no answer at all, or a server that is restarting. Any other refusal stays one. */
const isBroken = (error: unknown) => !(error instanceof ApiError) || error.status >= 502;

interface Following {
  exchange: CommanderExchange | null;
  controller: AbortController;
  failures: number;
  retry: ReturnType<typeof setTimeout> | undefined;
  silence: ReturnType<typeof setTimeout> | undefined;
}

/**
 * The way to the commander: asks, and follows each answer until it is over,
 * again after every broken connection. Works only while the view is open.
 */
export class CommanderLink {
  private session = new AbortController();
  private readonly followed = new Map<string, Following>();
  private reachable = true;

  constructor(private readonly api: CommanderApi, private readonly events: CommanderLinkEvents) {}

  start(): void {
    if (this.session.signal.aborted) this.session = new AbortController();
  }

  /** Lets go of every answer and of every attempt; following them again picks up everything. */
  stop(): void {
    this.session.abort();
    for (const id of [...this.followed.keys()]) this.forget(id);
  }

  /**
   * Asks, with the same id again after a broken connection so that nothing is asked twice, then follows the answer.
   * `stop` ends the attempts; one that is under way finishes, so that it is known whether the server has the question.
   */
  async ask(input: AskCommander, stop?: AbortSignal): Promise<void> {
    const exchange = await this.retrying(() => this.api.ask(input), stop);
    this.events.onExchange(exchange);
    this.follow(exchange.id);
  }

  /** The operator's word, sent again under the same id after a broken connection; the server carries nothing out twice. */
  decide(input: DecideCommanderConfirmations, stop?: AbortSignal): Promise<CommanderDecision> {
    return this.retrying(() => this.api.decide(input), stop);
  }

  state(): Promise<CommanderState> {
    return this.retrying(() => this.api.state());
  }

  follow(id: string): void {
    if (this.session.signal.aborted || this.followed.has(id)) return;
    const following: Following = { exchange: null, controller: new AbortController(), failures: 0, retry: undefined, silence: undefined };
    this.followed.set(id, following);
    this.connect(id, following);
  }

  forget(id: string): void {
    const following = this.followed.get(id);
    if (!following) return;
    this.followed.delete(id);
    clearTimeout(following.retry);
    clearTimeout(following.silence);
    following.controller.abort();
  }

  private connect(id: string, following: Following) {
    const controller = following.controller = new AbortController();
    const listen = () => {
      clearTimeout(following.silence);
      following.silence = setTimeout(() => controller.abort(), SILENCE_MS);
    };
    listen();
    this.api.follow(id, (event) => {
      if (this.followed.get(id) !== following) return;
      listen();
      following.failures = 0;
      this.setReachable(true);
      this.receive(id, following, event);
    }, controller.signal).then(() => {
      if (this.followed.get(id) === following) this.forget(id);
    }, (error: unknown) => {
      clearTimeout(following.silence);
      if (this.followed.get(id) !== following) return;
      if (!isBroken(error)) {
        this.forget(id);
        this.events.onLost(id);
        return;
      }
      following.failures += 1;
      if (following.failures >= UNREACHABLE_AFTER) this.setReachable(false);
      following.retry = setTimeout(() => this.connect(id, following), retryDelay(following.failures));
    });
  }

  /** The first line of every connection is the whole exchange, so it replaces what was known. */
  private receive(id: string, following: Following, event: CommanderEvent) {
    const { exchange } = following;
    let next: CommanderExchange;
    if (event.type === "show") return this.events.onShow(id, event.path);
    if (event.type === "exchange") next = event.exchange;
    else if (!exchange || event.type === "alive") return;
    else if (event.type === "text") next = { ...exchange, answer: exchange.answer + event.text };
    else if (event.type === "step") next = { ...exchange, steps: upsert(exchange.steps, event.step) };
    else next = { ...exchange, confirmations: upsert(exchange.confirmations, event.confirmation) };
    following.exchange = next;
    this.events.onExchange(next);
  }

  private async retrying<T>(attempt: () => Promise<T>, stop?: AbortSignal): Promise<T> {
    const signal = stop ? AbortSignal.any([this.session.signal, stop]) : this.session.signal;
    for (let failures = 1; ; failures += 1) {
      try {
        // The server has it now, also when the view has closed meanwhile: a Stop must know that.
        const result = await attempt();
        this.setReachable(true);
        return result;
      } catch (error) {
        signal.throwIfAborted();
        if (!isBroken(error)) throw error;
        if (failures >= UNREACHABLE_AFTER) this.setReachable(false);
        await pause(retryDelay(failures), signal);
      }
    }
  }

  private setReachable(reachable: boolean) {
    if (reachable === this.reachable) return;
    this.reachable = reachable;
    this.events.onReachable(reachable);
  }
}

function upsert<T extends { id: string }>(items: readonly T[], item: T): T[] {
  return items.some((known) => known.id === item.id) ? items.map((known) => known.id === item.id ? item : known) : [...items, item];
}

function pause(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", done);
      resolve();
    }, milliseconds);
    signal.addEventListener("abort", done, { once: true });
  });
}
