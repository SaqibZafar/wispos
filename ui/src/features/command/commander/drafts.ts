import { useSyncExternalStore } from "react";
import type { CommanderFile, CommanderFileId } from "@paperclipai/shared";

/** Text that is not saved yet, and the file as it was when the editing began: saving sends its hash, so nobody overwrites what they have not seen. */
export interface Draft {
  content: string;
  base: CommanderFile;
}
type Drafts = Readonly<Partial<Record<CommanderFileId, Draft>>>;

/*
 * Kept outside the page. The menu, a shortcut or a spoken "show me the tasks"
 * may leave the page at any moment, so nothing asks then: coming back shows the
 * text as it was. Only closing the window would lose it, and that asks.
 */
let drafts: Drafts = {};
const listeners = new Set<() => void>();

const askBeforeUnload = (event: BeforeUnloadEvent) => {
  event.preventDefault();
  event.returnValue = "";
};

export const draftOf = (id: CommanderFileId): Draft | undefined => drafts[id];

export function setDraft(id: CommanderFileId, draft: Draft | undefined): void {
  const { [id]: _replaced, ...others } = drafts;
  drafts = draft ? { ...others, [id]: draft } : others;
  // A desktop app before 0.5 has no window bridge and cannot ask: a refused close there would only do nothing, without a word.
  const canAsk = !window.wisposDesktop || window.wisposDesktop.window !== undefined;
  if (Object.keys(drafts).length > 0 && canAsk) window.addEventListener("beforeunload", askBeforeUnload);
  else window.removeEventListener("beforeunload", askBeforeUnload);
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export const useDraft = (id: CommanderFileId): Draft | undefined => useSyncExternalStore(subscribe, () => drafts[id]);

/** Whether any of the commander's files has text that is not saved yet: the ways to its page say so. */
export const useHasDrafts = (): boolean => useSyncExternalStore(subscribe, () => Object.keys(drafts).length > 0);
