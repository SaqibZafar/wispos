import "./menu.css";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import { Contained } from "../hud/Contained";
import { closeCommandMenu, takeMenuOpener, useCommandMenu } from "./menu-store";

const loadPanel = () => import("./MenuPanel");
const MenuPanel = lazy(loadPanel);

/**
 * Drawn while the panel's code is still on its way (only if it is opened
 * before the idle preload is done): the same frame and field, so what is typed
 * is kept and nothing moves when the rest arrives.
 */
function Shell({ query, onQuery }: { query: string; onQuery: (query: string) => void }) {
  return (
    <div className="cmd-menu-layer">
      <div className="cmd-menu-scrim" aria-hidden="true" onClick={closeCommandMenu} />
      <div role="dialog" aria-modal="true" aria-label="Menu" aria-busy="true" className="cmd-menu-panel"
        onKeyDown={(event) => { event.stopPropagation(); if (event.key === "Escape") closeCommandMenu(); }}>
        <div className="cmd-menu-head">
          <label className="cmd-menu-filter">
            <Search aria-hidden="true" />
            <span className="sr-only">Find a page, setting or action</span>
            <input autoFocus type="text" value={query} onChange={(event) => onQuery(event.target.value)} placeholder="Find a page, setting or action" autoComplete="off" />
          </label>
        </div>
        <div className="cmd-menu-body"><div className="cmd-menu-skeleton" role="status"><span className="sr-only">Loading the menu</span><i /></div></div>
      </div>
    </div>
  );
}

/** The menu could not be drawn: say so, and keep the way out. */
function Failed({ retry }: { retry: () => void }) {
  return (
    <div className="cmd-menu-layer">
      <div className="cmd-menu-scrim" aria-hidden="true" onClick={closeCommandMenu} />
      <div role="alertdialog" aria-modal="true" aria-label="Menu" className="cmd-menu-panel"
        onKeyDown={(event) => { event.stopPropagation(); if (event.key === "Escape") closeCommandMenu(); }}>
        <div className="cmd-menu-none">
          <p>The menu could not be shown.</p>
          <span>Every page is still open to you from the classic view.</span>
          <span className="cmd-menu-none__actions">
            <button type="button" className="cmd-button" autoFocus onClick={retry}>Try again</button>
            <button type="button" className="cmd-button" onClick={closeCommandMenu}>Close</button>
          </span>
        </div>
      </div>
    </div>
  );
}

/**
 * The full menu of the command view. Mounted for as long as the view is, it
 * costs nothing while closed: no reads and no listeners beyond the menu store.
 * Its code is fetched when the browser is idle, so the first opening is instant.
 */
export default function CommandMenu() {
  const part = useCommandMenu();
  const [query, setQuery] = useState("");
  const wasOpen = useRef(false);

  useEffect(() => {
    const idle = window.requestIdleCallback ?? ((run: () => void) => window.setTimeout(run, 1500));
    const cancel = window.cancelIdleCallback ?? window.clearTimeout;
    const handle = idle(() => { void loadPanel(); });
    return () => cancel(handle);
  }, []);

  // Focus goes back where it was: the button that opened the menu, or the page.
  useLayoutEffect(() => {
    if (part) { wasOpen.current = true; return; }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    const target = takeMenuOpener();
    setQuery("");
    if (target?.isConnected && (!document.activeElement || document.activeElement === document.body)) target.focus({ preventScroll: true });
  }, [part]);

  const close = useCallback(() => closeCommandMenu(), []);
  if (!part) return null;
  return (
    <Contained fallback={({ reloading, retry }) => reloading ? null : <Failed retry={retry} />}>
      <Suspense fallback={<Shell query={query} onQuery={setQuery} />}>
        <MenuPanel part={part} initialQuery={query} onClose={close} />
      </Suspense>
    </Contained>
  );
}
