import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Who the board user acts through. The commander works with the operator's own
 * authority, so a change it makes is theirs. This is how the activity log, a
 * comment and a new task still say that Wisp or Ultron made it.
 */
const current = new AsyncLocalStorage<string>();

export const runActingThrough = <T>(name: string, work: () => T): T => current.run(name, work);
/** The name, or null when the user acts directly. */
export const actingThrough = (): string | null => current.getStore() ?? null;
