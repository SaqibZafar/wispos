import { useSyncExternalStore, type ReactNode } from "react";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";

// One choice for every page while the window is open: a column hidden on one
// settings page stays hidden on the next.
let folded = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const read = () => folded;
function toggle() {
  folded = !folded;
  for (const listener of [...listeners]) listener();
}

/**
 * The page's own column (settings, an agent's sections, plugins) at the left of
 * the page in the command view. It stays mounted while folded, so its place
 * in a long list is still there when it comes back.
 */
export default function SideColumn({ label, children }: { label: string; children: ReactNode }) {
  const isFolded = useSyncExternalStore(subscribe, read, read);
  const name = isFolded ? `Show ${label}` : `Hide ${label}`;
  return (
    <div className="cmd-side" data-slot="command-side-column" data-folded={isFolded ? "" : undefined}>
      <div className="cmd-side__body" inert={isFolded}>{children}</div>
      <button type="button" className="cmd-side__fold" aria-expanded={!isFolded} aria-label={name} title={name} onClick={toggle}>
        {isFolded ? <PanelLeftOpen aria-hidden="true" /> : <PanelLeftClose aria-hidden="true" />}
        <span aria-hidden="true">Hide</span>
      </button>
    </div>
  );
}
