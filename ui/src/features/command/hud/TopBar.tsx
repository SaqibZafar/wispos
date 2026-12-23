import { useMemo } from "react";
import type { Company } from "@paperclipai/shared";
import {
  AudioLines, Boxes, Check, ChevronDown, ChevronsUpDown, CircleCheck, FolderOpen, History, Inbox, LayoutDashboard, Menu,
  MessageCircle, Package, PanelsTopLeft, Plus, Repeat, Search, Settings, SquarePen, Unplug, Users, type LucideIcon,
} from "lucide-react";
import { useAccountIdentity } from "@/api/companies-query";
import { CompanyPatternIcon } from "@/components/CompanyPatternIcon";
import { PaperclipLockup, PaperclipMark } from "@/components/PaperclipLockup";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useCompany } from "@/context/CompanyContext";
import { useDialogActions } from "@/context/DialogContext";
import { useHasCompanyLiveConnection } from "@/context/LiveUpdatesProvider";
import { useCloudInstance } from "@/hooks/useCloudInstance";
import { useCompanyOrder } from "@/hooks/useCompanyOrder";
import { useConnectivity, useConnectivityStore } from "@/lib/connectivity";
import { Link, useNavigate } from "@/lib/router";
import { PERSONA_IDS, PERSONAS, type PersonaId } from "../contract";
import { updateCommandPreferences, useCommandPreferences } from "../preferences";
import { Clock } from "./clock";
import { INTERFACE_SHORTCUT, setInterfaceMode } from "./interface-switch";

interface Destination { label: string; to: string; icon: LucideIcon }

const MAIN: Destination[] = [
  { label: "Chat", to: "/chats", icon: MessageCircle },
  { label: "Tasks", to: "/issues", icon: CircleCheck },
  { label: "Inbox", to: "/decisions", icon: Inbox },
  { label: "Agents", to: "/agents/all", icon: Users },
  { label: "Audit", to: "/activity", icon: History },
];
const MORE: Destination[] = [
  { label: "Dashboard", to: "/dashboard", icon: LayoutDashboard },
  { label: "Projects", to: "/projects", icon: FolderOpen },
  { label: "Routines", to: "/routines", icon: Repeat },
  { label: "Artifacts", to: "/artifacts", icon: Package },
  { label: "Skills", to: "/skills", icon: Boxes },
  { label: "Plugins", to: "/apps", icon: Unplug },
  { label: "Settings", to: "/company/settings", icon: Settings },
];

export const interfaceSettingsPath = (hasCompany: boolean) => hasCompany ? "/company/settings/interface" : "/instance/settings/interface";

const setPersona = (persona: string) => updateCommandPreferences({ persona: persona as PersonaId });

/** The palette listens for its shortcut, so the menu entry presses it. */
const openSearch = () => {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true }));
};

function Destinations({ items }: { items: Destination[] }) {
  return items.map(({ label, to, icon: Icon }) => (
    <DropdownMenuItem key={to} asChild><Link to={to}><Icon aria-hidden="true" /> {label}</Link></DropdownMenuItem>
  ));
}

function Actions() {
  const { openNewIssue } = useDialogActions();
  return (
    <>
      <DropdownMenuItem onSelect={() => openNewIssue()}><SquarePen aria-hidden="true" /> New task</DropdownMenuItem>
      <DropdownMenuItem onSelect={openSearch}><Search aria-hidden="true" /> Search</DropdownMenuItem>
    </>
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
  const title = live ? "Connected. Changes appear by themselves." : "Connected to WispOS.";
  return <span className="cmd-link" data-status={live ? "live" : "online"} role="status" title={title}><i aria-hidden="true" /><span>{live ? "Live" : "Online"}</span></span>;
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

export function TopBar({ company }: { company: Company | null }) {
  const { persona } = useCommandPreferences();
  const settings = interfaceSettingsPath(company !== null);

  return (
    <header className="cmd-top">
      <div className="cmd-top__start">
        <span className="cmd-brand">
          <PaperclipLockup className="cmd-brand__lockup" />
          <PaperclipMark decorative className="cmd-brand__mark" />
        </span>
        {company ? <CompanySwitcher company={company} /> : null}
        {company ? (
          <nav className="cmd-nav" aria-label="Main">
            {MAIN.map(({ label, to }) => <Link key={to} to={to}>{label}</Link>)}
            <DropdownMenu>
              <DropdownMenuTrigger asChild><button type="button">More <ChevronDown aria-hidden="true" /></button></DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="cmd-menu">
                <Actions />
                <DropdownMenuSeparator />
                <Destinations items={MORE} />
              </DropdownMenuContent>
            </DropdownMenu>
          </nav>
        ) : null}
      </div>

      <Clock />

      <div className="cmd-top__end">
        <Connection companyId={company?.id ?? null} />
        <PersonaToggle persona={persona} />
        <button type="button" className="cmd-classic" title={`Go back to the original interface (${INTERFACE_SHORTCUT})`} onClick={() => setInterfaceMode("classic")}>
          <PanelsTopLeft aria-hidden="true" /> Classic view
        </button>
        <Link to={settings} className="cmd-icon cmd-top__settings" aria-label="Interface and voice settings" title="Interface and voice settings">
          <Settings aria-hidden="true" />
        </Link>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className="cmd-icon cmd-top__menu" aria-label="Menu"><Menu aria-hidden="true" /></button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="cmd-menu">
            {company ? (
              <>
                <Actions />
                <DropdownMenuSeparator />
                <Destinations items={MAIN} />
                <DropdownMenuSeparator />
                <Destinations items={MORE} />
                <DropdownMenuSeparator />
              </>
            ) : null}
            <DropdownMenuLabel>Assistant</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={persona} onValueChange={setPersona}>
              {PERSONA_IDS.map((id) => <DropdownMenuRadioItem key={id} value={id}>{PERSONAS[id].name}</DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild><Link to={settings}><AudioLines aria-hidden="true" /> Interface and voice</Link></DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setInterfaceMode("classic")}><PanelsTopLeft aria-hidden="true" /> Classic view</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
