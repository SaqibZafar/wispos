import { Navigate, useActiveCompanyPrefix } from "@/lib/router";
import { QueryErrorState } from "@/components/QueryView";
import { useCommandPreferences } from "@/features/command/preferences";
import { useCompanyHomePath } from "@/hooks/useCompanyHomePath";

/**
 * Redirects to the company home (Dashboard, or Responsibilities when that
 * experiment is on; the command screen in the command interface). Renders
 * nothing until the flag is known, so the user is never sent to one home and
 * then bounced to the other.
 *
 * `to` is company-relative; the router's `Navigate` applies the prefix.
 */
export function CompanyHomeRedirect() {
  const { path, loaded, error, retry } = useCompanyHomePath();
  const prefix = useActiveCompanyPrefix();
  const { interfaceMode } = useCommandPreferences();
  if (interfaceMode === "command" && prefix) return <Navigate to={`/${prefix}/command`} replace />;
  if (error) return <QueryErrorState error={error} size="page" action="load your settings" onRetry={retry} />;
  if (!loaded) return null;
  return <Navigate to={path} replace />;
}
