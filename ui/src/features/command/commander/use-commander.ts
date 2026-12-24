import { queryOptions, useQuery } from "@tanstack/react-query";
import { commanderApi } from "@/api/commander";
import { queryKeys } from "@/lib/queryKeys";
import { PERSONAS } from "../contract";
import { useCommandPreferences } from "../preferences";

export const commanderStateQuery = queryOptions({ queryKey: queryKeys.commander.state, queryFn: () => commanderApi.state() });

/** The persona's name, which is the name the commander goes by in this window. */
export function useCommanderName(): string {
  return PERSONAS[useCommandPreferences().persona].name;
}

/**
 * The commander's name for the ways to its page, null where the state says it does not exist. While the state is on its
 * way the entry shows: the desktop app and every local start have a commander, and an entry that comes late would flicker.
 */
export function useCommanderEntry(): string | null {
  const name = useCommanderName();
  const { data } = useQuery(commanderStateQuery);
  return data?.unavailable ? null : name;
}

/** The commander's name where it exists on this installation, otherwise null (also while that is not known yet). */
export function usePresentCommander(): string | null {
  const name = useCommanderName();
  const { data } = useQuery(commanderStateQuery);
  return data && data.unavailable === null ? name : null;
}
