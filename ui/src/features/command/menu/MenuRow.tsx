import { ArrowUpRight, Pin, PinOff } from "lucide-react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { StatusIcon } from "@/components/StatusIcon";
import { Link } from "@/lib/router";
import type { MenuEntry } from "./menu-entries";

export interface RowControls {
  /** The control of the grid that is in the Tab order; null outside the grid, where every control is. */
  active: string | null;
  inGrid: boolean;
  pins: ReadonlySet<string>;
  canPin: boolean;
  togglePin: (key: string) => void;
  /** A page was chosen: the menu closes, even when it is the page already open. */
  onOpen: () => void;
  onAction: (entry: MenuEntry) => void;
}

const navProps = (id: string, { active, inGrid }: Pick<RowControls, "active" | "inGrid">) =>
  inGrid ? { "data-nav": id, tabIndex: id === active ? 0 : -1 } : {};

function Body({ entry }: { entry: MenuEntry }) {
  const Icon = entry.icon;
  return (
    <>
      {entry.agent ? <AgentAvatar agent={entry.agent} size={20} />
        : entry.taskStatus ? <StatusIcon status={entry.taskStatus} size="sm" />
          : Icon ? <Icon aria-hidden="true" className="cmd-menu-row__icon" /> : null}
      <span className="cmd-menu-row__label">{entry.label}</span>
      {entry.state ? <span className="cmd-menu-row__state" data-tone={entry.state.tone}>{entry.state.label}</span> : null}
      {entry.count ? (
        <span className="cmd-count cmd-menu-row__count" data-tone={entry.count.tone} aria-label={`${entry.count.value} ${entry.count.label}`}>
          {entry.count.value > 99 ? "99+" : entry.count.value}
        </span>
      ) : null}
      {entry.href ? <ArrowUpRight aria-hidden="true" className="cmd-menu-row__out" /> : null}
    </>
  );
}

/** One entry: a link for a page, a button for an action, and beside it its chat and its pin. */
export function MenuRow({ entry, current, best, controls }: { entry: MenuEntry; current: boolean; best: boolean; controls: RowControls }) {
  const common = {
    ...navProps(entry.key, controls),
    className: "cmd-menu-row",
    "data-entry": entry.key,
    "data-best": best || undefined,
    "data-selected": entry.selected || undefined,
  };
  let main;
  if (entry.to) {
    main = <Link to={entry.to} {...common} aria-current={current ? "page" : undefined} onClick={controls.onOpen}><Body entry={entry} /></Link>;
  } else if (entry.href) {
    main = <a href={entry.href} target="_blank" rel="noreferrer" {...common} onClick={controls.onOpen}><Body entry={entry} /><span className="sr-only"> (opens in a new tab)</span></a>;
  } else {
    main = (
      <button type="button" {...common} aria-pressed={entry.selected === undefined ? undefined : entry.selected} onClick={() => controls.onAction(entry)}>
        <Body entry={entry} />
      </button>
    );
  }
  const pinned = entry.pinKey ? controls.pins.has(entry.pinKey) : false;
  const pinLabel = `${pinned ? "Unpin" : "Pin"} ${entry.label}`;
  const SideIcon = entry.side?.icon;
  return (
    <li className="cmd-menu-item" data-compact={entry.compact || undefined} data-current={current || undefined}>
      {main}
      {entry.side && SideIcon ? (
        <Link to={entry.side.to} {...navProps(`${entry.key}:side`, controls)} className="cmd-menu-side" aria-label={entry.side.label} title={entry.side.label} onClick={controls.onOpen}>
          <SideIcon aria-hidden="true" />
        </Link>
      ) : null}
      {entry.pinKey && controls.canPin ? (
        <button
          type="button"
          {...navProps(`${entry.key}:pin`, controls)}
          className="cmd-menu-side cmd-menu-pin"
          aria-label={pinLabel}
          aria-pressed={pinned}
          title={`${pinLabel} ${pinned ? "from" : "to"} the sidebar`}
          onClick={() => controls.togglePin(entry.pinKey!)}
        >
          {pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
        </button>
      ) : null}
    </li>
  );
}
