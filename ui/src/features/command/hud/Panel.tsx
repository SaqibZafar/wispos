import { useEffect, useId, useRef, type CSSProperties, type ReactNode, type RefObject } from "react";
import { ArrowUpRight, ChevronDown, RefreshCcw } from "lucide-react";
import { describeError } from "@/api/errors";
import type { QueryViewState } from "@/components/QueryView";
import { useConnectivity } from "@/lib/connectivity";
import { Link } from "@/lib/router";
import { togglePanel, usePanelCollapsed, type PanelId } from "./panel-state";

const GLOW_MS = 1_200;

interface PanelProps {
  id: PanelId;
  title: string;
  side: "left" | "right";
  /** Place in the entrance sequence. */
  order: number;
  count?: number | null;
  /** Marks a count that waits for you rather than one that only informs. */
  waiting?: boolean;
  /** The full page behind the panel. */
  to?: string;
  linkLabel?: string;
  /** The read behind the panel. Panels without one are always ready. */
  view?: Pick<QueryViewState<unknown>, "kind" | "data" | "error" | "retry" | "isFetching">;
  /** What the read does, for its error message: "load your agents". */
  action?: string;
  /** Changes when there is something new to see. */
  news?: string | number | null;
  /** Shown instead of the children once loaded. */
  empty?: ReactNode;
  rows?: number;
  children: ReactNode;
}

function Skeleton({ rows }: { rows: number }) {
  return (
    <div className="cmd-skeleton" role="status">
      <span className="sr-only">Loading</span>
      {Array.from({ length: rows }, (_, index) => <i key={index} style={{ width: `${88 - ((index * 23) % 41)}%` }} />)}
    </div>
  );
}

function Failed({ view, action }: { view: NonNullable<PanelProps["view"]>; action?: string }) {
  const { title, body } = describeError(view.error, { action });
  return (
    <div className="cmd-empty" role="alert">
      <p className="cmd-empty__title">{title}</p>
      <p>{body}</p>
      <button type="button" className="cmd-button" onClick={view.retry} disabled={view.isFetching}>
        <RefreshCcw aria-hidden="true" /> {view.isFetching ? "Trying again…" : "Try again"}
      </button>
    </div>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="cmd-empty">
      <p className="cmd-empty__title">{title}</p>
      {children ? <p>{children}</p> : null}
      {action}
    </div>
  );
}

/** The panel still shows its last answer, but the refresh behind it failed. */
function Refresh({ view }: { view: NonNullable<PanelProps["view"]> }) {
  const online = useConnectivity().status === "online";
  // During an outage the whole screen says so already.
  if (!online || view.data === undefined || (view.kind !== "stale" && view.kind !== "error")) return null;
  return (
    <button type="button" className="cmd-panel__stale" onClick={view.retry} disabled={view.isFetching} title="This panel could not refresh. Try again.">
      <RefreshCcw aria-hidden="true" /> {view.isFetching ? "Refreshing…" : "Not refreshed"}
    </button>
  );
}

/** News lights the panel's own edge for a moment: where something changed, without reading everything. */
function useNews(panel: RefObject<HTMLElement | null>, news: PanelProps["news"]) {
  const previous = useRef<PanelProps["news"]>(undefined);
  useEffect(() => {
    // The first answer is the state of things, not news.
    if (previous.current != null && news != null && previous.current !== news) {
      panel.current?.animate?.([{ opacity: 1 }, { opacity: 0 }], { duration: GLOW_MS, easing: "ease-out", pseudoElement: "::after" });
    }
    if (news != null) previous.current = news;
  }, [panel, news]);
}

export function Panel({
  id, title, side, order, count, waiting = false, to, linkLabel, view, action, news, empty, rows = 4, children,
}: PanelProps) {
  const collapsed = usePanelCollapsed(id);
  const bodyId = useId();
  const section = useRef<HTMLElement>(null);
  useNews(section, news);

  const content = !view || view.data !== undefined ? empty ?? children
    : view.kind === "error" ? <Failed view={view} action={action} />
      : view.kind === "reconnecting"
        ? <Empty title="Waiting for the connection">This fills in by itself once WispOS answers again.</Empty>
        : <Skeleton rows={rows} />;

  return (
    <section
      ref={section}
      className="cmd-panel"
      data-panel={id}
      data-side={side}
      data-collapsed={collapsed || undefined}
      style={{ "--cmd-order": order } as CSSProperties}
      aria-label={title}
    >
      <header className="cmd-panel__head">
        <h2>
          <button type="button" aria-expanded={!collapsed} aria-controls={bodyId} onClick={() => togglePanel(id)}>
            <span>{title}</span>{" "}
            {count != null ? <span className="cmd-count" data-waiting={(waiting && count > 0) || undefined}>{count}</span> : null}
            <ChevronDown aria-hidden="true" className="cmd-panel__chevron" />
          </button>
        </h2>
        {view ? <Refresh view={view} /> : null}
        {to ? <Link to={to} className="cmd-icon" aria-label={linkLabel} title={linkLabel}><ArrowUpRight aria-hidden="true" /></Link> : null}
      </header>
      <div id={bodyId} className="cmd-panel__body" hidden={collapsed}>{content}</div>
    </section>
  );
}
