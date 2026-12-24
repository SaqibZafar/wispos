import type { VoiceAssistant } from "../contract";

export type AssistantActions = Pick<VoiceAssistant,
  "getLevels" | "install" | "startListening" | "stopListening" | "submit" | "decide" | "preview" | "interrupt" | "silence" | "stopWork">;
export type AssistantState = Omit<VoiceAssistant, keyof AssistantActions>;

/** A single value that React can follow. */
export class Observable<T> {
  private readonly listeners = new Set<() => void>();

  constructor(private value: T) {}

  readonly get = (): T => this.value;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  set(value: T): void {
    this.value = value;
    for (const listener of [...this.listeners]) listener();
  }
}

/** Text that grows word by word is shown at most this often. */
const TEXT_INTERVAL_MS = 66;

/**
 * What the screen sees of the assistant. Lives outside React, so only the
 * components that read it render, and many changes at once make one update.
 */
export class AssistantStore {
  readonly view: Observable<VoiceAssistant>;
  private scheduled = false;
  private later: ReturnType<typeof setTimeout> | undefined;
  private shownAt = 0;

  constructor(private readonly read: () => AssistantState, actions: AssistantActions) {
    this.view = new Observable<VoiceAssistant>({ ...actions, ...read() });
  }

  /** Something may have changed. */
  readonly touch = (): void => {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(this.refresh);
  };

  private readonly refresh = () => {
    this.scheduled = false;
    clearTimeout(this.later);
    const next = this.read();
    const current = this.view.get();
    const changed = (Object.keys(next) as Array<keyof AssistantState>).filter((key) => next[key] !== current[key]);
    if (!changed.length) return;
    const now = performance.now();
    const wait = this.shownAt + TEXT_INTERVAL_MS - now;
    if (wait > 0 && changed.every((key) => key === "partial" || key === "turns")) {
      this.later = setTimeout(this.refresh, wait);
      return;
    }
    this.shownAt = now;
    this.view.set({ ...current, ...next });
  };
}
