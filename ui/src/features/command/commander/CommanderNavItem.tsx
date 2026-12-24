import { BrainCircuit } from "lucide-react";
import { SidebarNavItem } from "@/components/SidebarNavItem";
import { useHasDrafts } from "./drafts";
import { commanderPath } from "./path";
import { useCommanderEntry } from "./use-commander";

/** The commander's page in a classic sidebar, under the name it goes by now, where there is a commander. */
export function CommanderNavItem({ className }: { className?: string }) {
  const name = useCommanderEntry();
  const unsaved = useHasDrafts();
  if (name === null) return null;
  return <SidebarNavItem className={className} to={commanderPath(true)} label={name} icon={BrainCircuit} textBadge={unsaved ? "Unsaved" : undefined} />;
}
