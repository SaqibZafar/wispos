import type { PluginUiSlotType } from "@paperclipai/shared";
import { usePluginLaunchers, PluginLauncherButton } from "@/plugins/launchers";
import { PluginSlotMount, usePluginSlots, type PluginSlotContext } from "@/plugins/slots";
import { Contained } from "../hud/Contained";
import { scoreEntry } from "./menu-filter";

interface PluginPartProps {
  context: PluginSlotContext;
  query: string;
  onNavigate: () => void;
}

const matches = (query: string, ...labels: string[]) => scoreEntry({ label: labels[0] ?? "", names: labels.slice(1).map((label) => label.toLowerCase()) }, query) > 0;

/** What plugins add to the classic sidebar: links, launchers and panels. */
function SidebarParts({ context, query, onNavigate }: PluginPartProps) {
  const slotTypes: PluginUiSlotType[] = query ? ["sidebar"] : ["sidebar", "sidebarPanel"];
  const { slots } = usePluginSlots({ slotTypes, companyId: context.companyId, enabled: !!context.companyId });
  const { launchers, contributionsByPluginId } = usePluginLaunchers({ placementZones: ["sidebar"], companyId: context.companyId, enabled: !!context.companyId });
  const shownSlots = slots.filter((slot) => matches(query, slot.displayName, slot.pluginDisplayName, "plugin"));
  const shownLaunchers = launchers.filter((launcher) => matches(query, launcher.displayName, launcher.pluginDisplayName, "plugin"));
  if (!shownSlots.length && !shownLaunchers.length) return null;
  return (
    <section className="cmd-menu-section" aria-labelledby="cmd-menu-plugins">
      <h3 id="cmd-menu-plugins" className="cmd-menu-section__title">From plugins</h3>
      {/* A plugin's links take you to a page: the menu closes as for its own entries. */}
      <div className="cmd-menu-plugins" data-menu-plugin="" onClick={(event) => { if ((event.target as Element).closest("a[href]")) onNavigate(); }}>
        {shownSlots.map((slot) => (
          <PluginSlotMount key={`${slot.pluginKey}:${slot.id}`} slot={slot} context={context} className="cmd-menu-plugin" missingBehavior="placeholder" />
        ))}
        {shownLaunchers.map((launcher) => {
          const contribution = contributionsByPluginId.get(launcher.pluginId);
          return contribution ? (
            <PluginLauncherButton key={`${launcher.pluginKey}:${launcher.id}`} launcher={launcher} context={context} contribution={contribution} className="cmd-menu-plugin" onActivated={onNavigate} />
          ) : null;
        })}
      </div>
    </section>
  );
}

/** What plugins add to the account menu and beside it. */
function AccountParts({ context, query, onNavigate }: PluginPartProps) {
  const { slots } = usePluginSlots({
    slotTypes: ["sidebarAccountMenuAction", "sidebarFooterAction", "sidebarAccountMenuHeaderMeta"],
    companyId: context.companyId,
  });
  const shown = slots.filter((slot) => matches(query, slot.displayName, slot.pluginDisplayName, "account", "plugin"));
  if (!shown.length) return null;
  return (
    <div className="cmd-menu-plugins" data-menu-plugin="" onClick={(event) => { if ((event.target as Element).closest("a[href]")) onNavigate(); }}>
      {shown.map((slot) => (
        <PluginSlotMount
          key={`${slot.pluginKey}:${slot.id}`}
          slot={slot}
          context={context}
          className="cmd-menu-plugin"
          componentProps={{
            sidebarAccountMenuAction: { variant: "compact", onNavigate },
            sidebarFooterAction: { variant: "sidebar" },
            sidebarAccountMenuHeaderMeta: { menuOpen: true },
          }}
          fallback={null}
        />
      ))}
    </div>
  );
}

/** A plugin that fails takes only its own part with it. */
export const PluginSidebarParts = (props: PluginPartProps) => <Contained><SidebarParts {...props} /></Contained>;
export const PluginAccountParts = (props: PluginPartProps) => <Contained><AccountParts {...props} /></Contained>;
