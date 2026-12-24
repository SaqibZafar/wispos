import "./classic-return.css";
import { useEffect, useId, useSyncExternalStore } from "react";
import { X } from "lucide-react";
import { PERSONAS } from "../contract";
import { getCommandPreferences, updateCommandPreferences, useCommandPreferences } from "../preferences";
import { INTERFACE_SHORTCUT, setInterfaceMode } from "./interface-switch";

/**
 * The first visit to classic explains the way back, once. It is marked seen at
 * once, so a reload does not bring it back, and stays up for this visit until
 * it is closed, the page is used, or the way back is taken.
 */
let noteOpen = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const readNote = () => noteOpen;
function setNote(open: boolean) {
  if (noteOpen === open) return;
  noteOpen = open;
  for (const listener of [...listeners]) listener();
}

function useFirstVisitNote() {
  useEffect(() => {
    if (getCommandPreferences().classicNoteSeen) return;
    updateCommandPreferences({ classicNoteSeen: true });
    setNote(true);
  }, []);
  // Gone back by the shortcut or the account menu: the note has done its work.
  useEffect(() => () => { if (getCommandPreferences().interfaceMode !== "classic") setNote(false); }, []);
  const open = useSyncExternalStore(subscribe, readNote, readNote);
  // Once the page is being used, the note has been read: it gives way.
  useEffect(() => {
    if (!open) return;
    const away = (event: Event) => {
      if (!(event.target instanceof Element && event.target.closest(".cmd-return"))) setNote(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setNote(false); };
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  return open;
}

/** Only for tests: forget this visit. */
export const resetClassicNote = () => setNote(false);

/**
 * The way from the classic interface back to the command view: at the top
 * right of every classic page, or floating where no toolbar can be seen.
 */
export default function ClassicReturn({ floating = false, onReturn }: { floating?: boolean; onReturn?: () => void }) {
  const { interfaceMode, persona } = useCommandPreferences();
  if (interfaceMode !== "classic") return null;
  return <Return floating={floating} persona={persona} onReturn={onReturn} />;
}

function Return({ floating, persona, onReturn }: { floating: boolean; persona: keyof typeof PERSONAS; onReturn?: () => void }) {
  const note = useFirstVisitNote();
  const noteId = useId();
  const { name } = PERSONAS[persona];
  const label = `${name} view`;
  const back = () => {
    setNote(false);
    onReturn?.();
    setInterfaceMode("command");
  };

  return (
    <span className="cmd-return" data-floating={floating || undefined} data-persona={persona}>
      <button
        type="button"
        className="cmd-return__button"
        title={`${label} (${INTERFACE_SHORTCUT})`}
        aria-describedby={note ? noteId : undefined}
        onClick={back}
      >
        <i className="cmd-return__lamp" aria-hidden="true" />
        <span className="cmd-return__label">{label}</span>
      </button>
      {note ? (
        <span className="cmd-return__note" id={noteId} role="status">
          <span>Back to {name}: here, or <kbd>{INTERFACE_SHORTCUT}</kbd></span>
          <button type="button" aria-label="Close the note" onClick={() => setNote(false)}><X aria-hidden="true" /></button>
        </span>
      ) : null}
    </span>
  );
}
