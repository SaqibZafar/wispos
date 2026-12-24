import "../hud/hud.css";
import "./menu.css";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Search, X } from "lucide-react";
import { useCompany } from "@/context/CompanyContext";
import { useDialogActions } from "@/context/DialogContext";
import { useTheme } from "@/context/ThemeContext";
import { useSignOut } from "@/hooks/useSignOut";
import { extractCompanyPrefixFromPath } from "@/lib/company-routes";
import { useLocation, useNavigate } from "@/lib/router";
import type { PersonaId } from "../contract";
import { updateCommandPreferences } from "../preferences";
import { setInterfaceMode } from "../hud/interface-switch";
import { agentSetupOptions } from "../hud/setup-options";
import { buildMenu, SECTION_LIMITS, type ClassicTheme, type ColumnId, type MenuEntry, type MenuFacts, type MenuSection } from "./menu-entries";
import { filterMenu } from "./menu-filter";
import { ARROWS, nextInDirection } from "./menu-grid";
import type { MenuPart } from "./menu-store";
import { MenuRow, type RowControls } from "./MenuRow";
import { PluginAccountParts, PluginSidebarParts } from "./MenuPlugins";
import { useMenuFacts } from "./use-menu-facts";

const COLUMNS: { id: ColumnId; label: string }[] = [
  { id: "pages", label: "Pages" },
  { id: "organization", label: "Organization" },
  { id: "settings", label: "Settings" },
  { id: "work", label: "Agents and recent work" },
];

/** Everything the arrow keys move between: the menu's own controls and what plugins put in it. */
const NAV_SELECTOR = "[data-nav], [data-menu-plugin] :is(a[href], button:not(:disabled))";

/** The palette listens for its shortcut, so the menu presses it. */
const openPalette = () => {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, ctrlKey: true, bubbles: true, cancelable: true }));
};

/** The page now open, without the organization's prefix. */
function usePagePath() {
  const { pathname } = useLocation();
  const prefix = extractCompanyPrefixFromPath(pathname);
  if (!prefix) return pathname;
  const rest = pathname.split("/").slice(2).join("/");
  return `/${rest}`;
}

/** The entry for the page now open: the one whose address matches most of it. */
function currentTo(sections: readonly MenuSection[], path: string): string | null {
  let found: string | null = null;
  for (const section of sections) {
    for (const entry of section.entries) {
      const to = entry.to?.split("?")[0];
      if (!to || entry.key.startsWith("more:")) continue;
      if ((path === to || path.startsWith(`${to}/`)) && (!found || to.length > found.length)) found = to;
    }
  }
  return found;
}

function useActions(close: () => void, agents: MenuFacts["agents"]) {
  const { openNewIssue, openNewAgent, openNewProject, openOnboarding } = useDialogActions();
  const { companies, selectedCompanyId, setSelectedCompanyId } = useCompany();
  const navigate = useNavigate();
  const signOut = useSignOut({ onSignedOut: close });
  const { setTheme } = useTheme();
  return (entry: MenuEntry) => {
    const action = entry.action;
    if (!action) return;
    if (action.startsWith("persona:")) {
      // Choosing a look is not leaving: the menu stays and shows it.
      updateCommandPreferences({ persona: action.slice("persona:".length) as PersonaId });
      return;
    }
    if (action.startsWith("theme:")) {
      setTheme(action.slice("theme:".length) as ClassicTheme);
      return;
    }
    close();
    if (action.startsWith("organization:")) {
      const other = companies.find((company) => company.id === action.slice("organization:".length));
      if (!other) return;
      setSelectedCompanyId(other.id);
      navigate(`/${other.issuePrefix}/command`);
      return;
    }
    switch (action) {
      case "new-task": openNewIssue(); break;
      case "new-agent": openNewAgent(); break;
      case "new-project": openNewProject(); break;
      case "new-organization": openOnboarding({ initialStep: 1 }); break;
      case "setup": openOnboarding(selectedCompanyId ? agentSetupOptions(selectedCompanyId, agents?.map((row) => row.agent)) : {}); break;
      case "sign-out": signOut.mutate(); break;
      case "classic": setInterfaceMode("classic"); break;
      // After the menu has given focus back, so the palette keeps it.
      case "search": window.requestAnimationFrame(openPalette); break;
    }
  };
}

function Section({ section, filtering, path, best, controls, children }: {
  section: MenuSection; filtering: boolean; path: string | null; best: string | null; controls: RowControls; children?: ReactNode;
}) {
  const id = useId();
  const limit = filtering ? undefined : SECTION_LIMITS[section.id];
  const entries = limit ? section.entries.slice(0, limit) : section.entries;
  // Room kept while the list loads stays for this opening, so nothing below it jumps when it arrives.
  const [reserved] = useState(() => section.loadingRows && section.holdsRoom ? Math.min(entries.length, limit ?? Infinity) + section.loadingRows + (section.more ? 1 : 0) : 0);
  if (!entries.length && !section.loadingRows && !children) return null;
  const rows = section.loadingRows ? 0 : reserved;
  return (
    <section className="cmd-menu-section" aria-labelledby={id} data-section={section.id}>
      <h3 id={id} className="cmd-menu-section__title">{section.title}</h3>
      <ul className="cmd-menu-list" data-compact={section.entries.some((entry) => entry.compact) || undefined} style={rows ? { minHeight: `calc(${rows} * var(--cmd-menu-row))` } : undefined}>
        {entries.map((entry) => (
          <MenuRow key={entry.key} entry={entry} current={!!path && entry.to?.split("?")[0] === path} best={entry.key === best} controls={controls} />
        ))}
        {section.loadingRows ? Array.from({ length: section.loadingRows }, (_, index) => <li key={index} className="cmd-menu-skeleton" aria-hidden="true"><i /></li>) : null}
        {!filtering && section.more && section.entries.length > (limit ?? Infinity) ? (
          <MenuRow entry={section.more} current={false} best={false} controls={controls} />
        ) : null}
      </ul>
      {children}
    </section>
  );
}

export default function MenuPanel({ part, initialQuery, onClose }: { part: MenuPart; initialQuery: string; onClose: () => void }) {
  const facts = useMenuFacts();
  const sections = useMemo(() => buildMenu(facts), [facts]);
  const [query, setQuery] = useState(initialQuery);
  const filtered = useMemo(() => filterMenu(sections, query), [sections, query]);
  const filtering = query.trim().length > 0;
  const pagePath = usePagePath();
  const current = currentTo(sections, pagePath);
  const best = filtered.best?.key ?? null;
  const run = useActions(onClose, facts.agents);
  const panel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const { selectedCompany } = useCompany();
  const [active, setActive] = useState<string | null>(null);

  const actions = filtered.sections.find((section) => section.id === "actions");
  const navOrder = useMemo(() => filtered.sections.flatMap((section) => section.id === "actions" ? [] : section.entries.flatMap((entry) => [
    entry.key, ...(entry.side ? [`${entry.key}:side`] : []), ...(entry.pinKey && facts.canPin ? [`${entry.key}:pin`] : []),
  ])), [filtered.sections, facts.canPin]);
  const roving = active && navOrder.includes(active) ? active : navOrder[0] ?? null;

  const controls: RowControls = {
    active: roving,
    inGrid: true,
    pins: new Set(facts.pins),
    canPin: facts.canPin,
    togglePin: facts.togglePin,
    onOpen: onClose,
    onAction: run,
  };
  // The actions bar is its own stop in the Tab order: every button in it can be reached with Tab.
  const actionControls: RowControls = { ...controls, active: null, inGrid: false };

  // A page opened some other way (a plugin, the assistant, the back button) closes the menu too.
  const { key: locationKey } = useLocation();
  const openedAt = useRef(locationKey);
  useEffect(() => { if (locationKey !== openedAt.current) onClose(); }, [locationKey, onClose]);

  // Narrowing the list leaves the panel its height: the field and the actions stay where they were.
  useLayoutEffect(() => {
    const element = panel.current;
    if (element) element.style.minHeight = `${element.offsetHeight}px`;
  }, []);

  useLayoutEffect(() => {
    if (part === "settings") {
      const first = panel.current?.querySelector<HTMLElement>('[data-section="settings"] [data-nav]');
      if (first) {
        setActive(first.dataset.nav ?? null);
        first.focus();
        first.scrollIntoView({ block: "nearest" });
        return;
      }
    }
    input.current?.focus();
    // Only on opening, and when asked for the settings again.
  }, [part]);

  const navItems = () => Array.from(panel.current?.querySelectorAll<HTMLElement>(NAV_SELECTOR) ?? [])
    .filter((element) => element.getClientRects().length > 0);

  const focusItem = (element: HTMLElement | undefined) => {
    if (!element) return;
    if (element.dataset.nav) setActive(element.dataset.nav);
    element.focus();
    element.scrollIntoView({ block: "nearest" });
  };

  const navigate = useNavigate();
  const openBest = () => {
    if (filtering && !filtered.best) {
      onClose();
      navigate(`/search?q=${encodeURIComponent(query.trim())}`);
      return;
    }
    panel.current?.querySelector<HTMLElement>(`[data-entry="${CSS.escape(best ?? "")}"]`)?.click();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Shortcuts of the page beneath, and holding Space to talk, wait while the menu is open.
    if (!event.ctrlKey && !event.metaKey) event.stopPropagation();
    // The palette's own shortcut opens it in place of the menu, not on top of it.
    else if (event.key.toLowerCase() === "k" && !event.shiftKey && !event.altKey) onClose();
    const target = event.target as HTMLElement;
    const inField = target === input.current;
    if (event.key === "Escape") {
      event.preventDefault();
      if (query) {
        setQuery("");
        input.current?.focus();
      } else {
        onClose();
      }
      return;
    }
    if (event.key === "Tab") {
      const stops = Array.from(panel.current?.querySelectorAll<HTMLElement>("input, button, a[href], [tabindex]") ?? [])
        .filter((element) => element.tabIndex >= 0 && !(element as HTMLButtonElement).disabled && element.getClientRects().length > 0);
      const at = stops.indexOf(target);
      const last = stops.length - 1;
      if (event.shiftKey ? at <= 0 : at === last) {
        event.preventDefault();
        stops[event.shiftKey ? last : 0]?.focus();
      }
      return;
    }
    if (inField) {
      if (event.key === "Enter") {
        event.preventDefault();
        openBest();
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        const items = navItems();
        focusItem((best && items.find((element) => element.dataset.nav === best)) || items[0]);
      }
      return;
    }
    if (!target.matches(NAV_SELECTOR)) return;
    const items = navItems();
    const from = items.indexOf(target);
    const direction = ARROWS[event.key];
    if (direction && from !== -1) {
      event.preventDefault();
      const next = nextInDirection(items.map((element) => element.getBoundingClientRect()), from, direction);
      if (next === from && direction === "up") input.current?.focus();
      else focusItem(items[next]);
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      focusItem(event.key === "Home" ? items[0] : items[items.length - 1]);
    } else if (event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // Typing anywhere goes on with the filter.
      event.preventDefault();
      setQuery((previous) => previous + event.key);
      input.current?.focus();
    }
  };

  const pluginContext = { companyId: selectedCompany?.id ?? null, companyPrefix: selectedCompany?.issuePrefix ?? null };
  const byColumn = (column: ColumnId) => filtered.sections.filter((section) => section.column === column && section.id !== "actions");
  const nothing = filtering && filtered.total === 0;

  return (
    <div className="cmd-menu-layer">
      <div className="cmd-menu-scrim" aria-hidden="true" onClick={onClose} />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label="Menu"
        aria-describedby={hintId}
        className="cmd-menu-panel"
        onKeyDown={onKeyDown}
        onFocus={(event) => { const nav = (event.target as HTMLElement).dataset.nav; if (nav) setActive(nav); }}
      >
        <i className="cmd-menu-panel__lamp" aria-hidden="true" />
        <div className="cmd-menu-head">
          <label className="cmd-menu-filter">
            <Search aria-hidden="true" />
            <span className="sr-only">Find a page, setting or action</span>
            <input
              ref={input}
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Find a page, setting or action"
              autoComplete="off"
              spellCheck={false}
              aria-controls="cmd-menu-grid"
            />
          </label>
          {actions ? (
            <ul className="cmd-menu-actions" aria-label="Actions">
              {actions.entries.map((entry) => (
                <MenuRow key={entry.key} entry={entry} current={false} best={entry.key === best} controls={actionControls} />
              ))}
            </ul>
          ) : null}
          <button type="button" className="cmd-icon cmd-menu-close" aria-label="Close menu" title="Close (Esc)" onClick={onClose}>
            <X aria-hidden="true" />
          </button>
        </div>
        <p id={hintId} className="sr-only">Type to narrow the list and press Enter to open the best match. Arrow keys move between entries; Escape clears the filter, then closes.</p>
        <div className="cmd-menu-body" id="cmd-menu-grid">
          {nothing ? (
            <div className="cmd-menu-none" role="status">
              <p>Nothing in the menu matches “{query.trim()}”.</p>
              <button type="button" className="cmd-button" onClick={openBest}><Search aria-hidden="true" /> Search WispOS for “{query.trim()}”</button>
            </div>
          ) : (
            <div className="cmd-menu-grid">
              {COLUMNS.map((column) => {
                const columnSections = byColumn(column.id);
                const plugins = column.id === "work" ? <PluginSidebarParts context={pluginContext} query={query} onNavigate={onClose} /> : null;
                if (!columnSections.length && !plugins) return null;
                return (
                  <nav key={column.id} className="cmd-menu-column" data-column={column.id} aria-label={column.label}>
                    {columnSections.map((section) => (
                      <Section key={section.id} section={section} filtering={filtering} path={current} best={best} controls={controls}>
                        {section.id === "account" ? <PluginAccountParts context={pluginContext} query={query} onNavigate={onClose} /> : null}
                      </Section>
                    ))}
                    {plugins}
                  </nav>
                );
              })}
            </div>
          )}
          {filtering && !nothing ? (
            <p className="cmd-menu-foot" role="status">
              {filtered.total === 1 ? "1 match" : `${filtered.total} matches`}. Enter opens <b>{filtered.best?.label}</b>.
            </p>
          ) : null}
        </div>
        {facts.pinError ? <p role="alert" className="cmd-menu-error">{facts.pinError}</p> : null}
      </div>
    </div>
  );
}
