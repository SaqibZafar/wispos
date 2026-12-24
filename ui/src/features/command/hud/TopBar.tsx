import { useEffect, useMemo, useRef, useState } from "react";
import type { Company } from "@paperclipai/shared";
import { Check, ChevronsUpDown, Menu, PanelsTopLeft, Plus, Settings } from "lucide-react";
import { useAccountIdentity } from "@/api/companies-query";
import { CompanyPatternIcon } from "@/components/CompanyPatternIcon";
import { PaperclipLockup, PaperclipMark } from "@/components/PaperclipLockup";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useCompany } from "@/context/CompanyContext";
import { useDialogActions } from "@/context/DialogContext";
import { useHasCompanyLiveConnection } from "@/context/LiveUpdatesProvider";
import { useCachedUnreadChatCount } from "@/hooks/useCachedUnreadChatCount";
import { useCloudInstance } from "@/hooks/useCloudInstance";
import { useCompanyOrder } from "@/hooks/useCompanyOrder";
import { useCoordinatorAttentionCount } from "@/hooks/useCoordinatorAttentionCount";
import { useConnectivity, useConnectivityStore } from "@/lib/connectivity";
import { Link, useLocation, useNavigate } from "@/lib/router";
import { PERSONA_IDS, PERSONAS, type PersonaId } from "../contract";
import { DESTINATIONS, type Destination } from "../menu/destinations";
import { closeCommandMenu, openCommandMenu, useCommandMenu } from "../menu/menu-store";
import { getCommandPreferences, updateCommandPreferences, useCommandPreferences } from "../preferences";
import { BarAnswer, BarAsk } from "./BarAsk";
import { BarCore } from "./BarCore";
import { Clock } from "./clock";
import { INTERFACE_SHORTCUT, setInterfaceMode } from "./interface-switch";
import { useCorePulse } from "./use-core-pulse";

export const interfaceSettingsPath = (hasCompany: boolean) => hasCompany ? "/company/settings/interface" : "/instance/settings/interface";

/**
 * The pages named in the bar, in order, and from which window width each has
 * room. The rest are in the menu. `match` is what else counts as being there.
 */
const BAR_PAGES: readonly { id: string; from: number; match?: readonly string[] }[] = [
  { id: "command", from: 1180 },
  { id: "chats", from: 1180 },
  { id: "tasks", from: 1180 },
  { id: "decisions", from: 1180, match: ["/inbox"] },
  { id: "agents", from: 1180, match: ["/agents"] },
  { id: "projects", from: 1600 },
  { id: "activity", from: 1760 },
  { id: "routines", from: 1880 },
];

const byId = new Map(DESTINATIONS.map((destination) => [destination.id, destination]));

/** The page's path without the organization's prefix: /ACM/issues/ACM-3 is /issues/ACM-3. */
export function pagePath(pathname: string, prefix: string | null) {
  const [first, ...rest] = pathname.split("/").filter(Boolean);
  const inside = prefix && first?.toUpperCase() === prefix.toUpperCase() ? rest : [first, ...rest].filter(Boolean);
  return `/${inside.join("/")}`;
}

export function isCurrent(path: string, to: string, match: readonly string[] = []) {
  return [to, ...match].some((root) => path === root || path.startsWith(`${root}/`));
}

/** Plays when the command view starts, not on every page it shows after that. */
let entered = false;
function useEntrance() {
  const [enter] = useState(() => !entered);
  useEffect(() => {
    entered = true;
    return () => { if (getCommandPreferences().interfaceMode === "classic") entered = false; };
  }, []);
  return enter;
}

const setPersona = (persona: string) => updateCommandPreferences({ persona: persona as PersonaId });

function MenuButton() {
  const open = useCommandMenu() !== null;
  return (
    <button
      type="button"
      className="cmd-menubutton"
      aria-haspopup="dialog"
      aria-expanded={open}
      title="Every page, setting and agent"
      onClick={() => (open ? closeCommandMenu() : openCommandMenu())}
    >
      <Menu aria-hidden="true" /> <span>Menu</span>
    </button>
  );
}

function CompanySwitcher({ company }: { company: Company }) {
  const { companies, setSelectedCompanyId } = useCompany();
  const { userId } = useAccountIdentity();
  const { openOnboarding } = useDialogActions();
  const cloud = useCloudInstance();
  const navigate = useNavigate();
  const active = useMemo(() => companies.filter(({ status }) => status !== "archived"), [companies]);
  const { orderedCompanies } = useCompanyOrder({ companies: active, userId });

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="cmd-switcher" aria-label={`${company.name}, switch organization`}>
          <CompanyPatternIcon companyName={company.name} logoUrl={company.logoUrl} className="cmd-switcher__logo" />
          <span>{company.name}</span>
          <ChevronsUpDown aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="cmd-menu">
        <DropdownMenuLabel>Organizations</DropdownMenuLabel>
        {orderedCompanies.map((other) => (
          <DropdownMenuItem
            key={other.id}
            onSelect={() => {
              if (other.id === company.id) return;
              setSelectedCompanyId(other.id);
              navigate(`/${other.issuePrefix}/command`);
            }}
          >
            <CompanyPatternIcon companyName={other.name} logoUrl={other.logoUrl} className="cmd-switcher__logo" />
            <span className="cmd-menu__name">{other.name}</span>
            {other.id === company.id ? <Check aria-label="Selected" /> : null}
          </DropdownMenuItem>
        ))}
        {cloud ? null : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => openOnboarding({ initialStep: 1 })}><Plus aria-hidden="true" /> New organization</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Count({ value, label }: { value: number; label: string }) {
  if (value <= 0) return null;
  return <span className="cmd-nav__count" aria-label={`${value} ${label}`}>{value > 99 ? "99+" : value}</span>;
}

/** The main pages, as many as there is room for; every one of them is in the menu as well. */
function Nav({ company }: { company: Company }) {
  const { pathname } = useLocation();
  const path = pagePath(pathname, company.issuePrefix);
  const unreadChats = useCachedUnreadChatCount(company.id);
  const waiting = useCoordinatorAttentionCount(company.id);
  const counts: Record<string, { value: number; label: string }> = {
    chats: { value: unreadChats, label: "unread" },
    decisions: { value: waiting, label: "waiting for you" },
  };

  return (
    <nav className="cmd-nav" aria-label="Main">
      {BAR_PAGES.map(({ id, from, match }) => {
        const page = byId.get(id) as Destination | undefined;
        if (!page) return null;
        const current = isCurrent(path, page.to, match);
        const Icon = page.icon;
        const home = id === "command";
        return (
          <Link
            key={id}
            to={home ? `/${company.issuePrefix}/command` : page.to}
            data-from={from}
            data-home={home || undefined}
            aria-current={current ? "page" : undefined}
            aria-label={home ? page.label : undefined}
            title={home ? page.label : undefined}
          >
            {home ? <Icon aria-hidden="true" /> : page.label}
            {counts[id] ? <Count {...counts[id]} /> : null}
          </Link>
        );
      })}
    </nav>
  );
}

/** Says whether what you see is live, and offers the retry when it is not. */
function Connection({ companyId }: { companyId: string | null }) {
  const { status } = useConnectivity();
  const store = useConnectivityStore();
  const live = useHasCompanyLiveConnection(companyId);
  if (status !== "online") {
    const label = status === "offline" ? "Offline" : "Reconnecting";
    return (
      <button type="button" className="cmd-link" data-status={status} title="Try to connect now" onClick={() => store.probeNow()}>
        <i aria-hidden="true" /><span>{label}</span>
      </button>
    );
  }
  const label = live ? "Live" : "Online";
  const title = live ? "Connected. Changes appear by themselves." : "Connected to WispOS.";
  return <span className="cmd-link" data-status={live ? "live" : "online"} role="status" title={title} aria-label={label}><i aria-hidden="true" /><span>{label}</span></span>;
}

function PersonaToggle({ persona }: { persona: PersonaId }) {
  return (
    <div className="cmd-personas" role="group" aria-label="Assistant">
      {PERSONA_IDS.map((id) => (
        <button key={id} type="button" aria-pressed={id === persona} title={PERSONAS[id].tagline} onClick={() => setPersona(id)}>
          {PERSONAS[id].name}
        </button>
      ))}
    </div>
  );
}

function SettingsButton({ company }: { company: Company | null }) {
  const open = useCommandMenu() === "settings";
  const label = "Settings";
  // The menu holds the organization's settings; without one only this computer's are left.
  if (!company) {
    return <Link to={interfaceSettingsPath(false)} className="cmd-icon cmd-top__settings" aria-label="Interface and voice settings" title="Interface and voice settings"><Settings aria-hidden="true" /></Link>;
  }
  return (
    <button
      type="button"
      className="cmd-icon cmd-top__settings"
      aria-label={label}
      title="Settings, including interface and voice"
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={() => (open ? closeCommandMenu() : openCommandMenu("settings"))}
    >
      <Settings aria-hidden="true" />
    </button>
  );
}

/** The core, the field and the answer: what the bar holds in the middle of every page but the command screen. */
function Assistant({ company }: { company: Company | null }) {
  const { state, agents } = useCorePulse(company?.id ?? null);
  const anchor = useRef<HTMLDivElement>(null);
  return (
    <>
      <div ref={anchor} className="cmd-top__mid" data-state={state}>
        <BarCore home={company ? `/${company.issuePrefix}/command` : "/"} state={state} agents={agents} />
        <BarAsk />
      </div>
      {/* After the anchor, so that its box is known when the answer is placed. */}
      <BarAnswer anchor={anchor} />
    </>
  );
}

/**
 * The one bar of the command view. On the command screen it carries the clock,
 * above every other page the small core and a field to talk to the assistant.
 */
export function TopBar({ company, place = "screen" }: { company: Company | null; place?: "screen" | "page" }) {
  const { persona } = useCommandPreferences();
  const enter = useEntrance();

  return (
    <header className="cmd-top" data-place={place} data-enter={enter || undefined}>
      <div className="cmd-top__start">
        <MenuButton />
        <span className="cmd-brand" aria-hidden="true">
          <PaperclipLockup className="cmd-brand__lockup" />
          <PaperclipMark decorative className="cmd-brand__mark" />
        </span>
        {company ? <CompanySwitcher company={company} /> : null}
        {company ? <Nav company={company} /> : null}
      </div>

      {place === "screen" ? <div className="cmd-top__mid"><Clock /></div> : <Assistant company={company} />}

      <div className="cmd-top__end">
        <Connection companyId={company?.id ?? null} />
        <PersonaToggle persona={persona} />
        <button
          type="button"
          className="cmd-classic"
          aria-label="Classic view"
          title={`Go back to the original interface (${INTERFACE_SHORTCUT})`}
          onClick={() => setInterfaceMode("classic")}
        >
          <PanelsTopLeft aria-hidden="true" /> <span>Classic view</span>
        </button>
        <SettingsButton company={company} />
      </div>
    </header>
  );
}
