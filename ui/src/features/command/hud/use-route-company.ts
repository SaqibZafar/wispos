import { useEffect, useMemo } from "react";
import type { Company } from "@paperclipai/shared";
import { useCompany } from "@/context/CompanyContext";
import { useToastActions } from "@/context/ToastContext";
import { resolveArchivedCompanyBounce, shouldSyncCompanySelectionFromRoute } from "@/lib/company-selection";
import { useLocation, useNavigate, useParams } from "@/lib/router";

type RouteCompany =
  | { kind: "loading" }
  /** The list could not be read. Not the same as an account without companies. */
  | { kind: "unavailable" }
  | { kind: "unknown"; prefix: string }
  | { kind: "none" }
  | { kind: "ready"; company: Company };

/** The company the URL names, kept in step with the selection the way Layout does it for its pages. */
export function useRouteCompany(): RouteCompany {
  const { companyPrefix } = useParams<{ companyPrefix?: string }>();
  const { companies, loading, companyListUnavailable, selectedCompanyId, selectionSource, setSelectedCompanyId } = useCompany();
  const { pushToast } = useToastActions();
  const { search } = useLocation();
  const navigate = useNavigate();
  const company = useMemo(() => {
    const wanted = companyPrefix?.toUpperCase();
    return companies.find(({ issuePrefix }) => issuePrefix.toUpperCase() === wanted) ?? null;
  }, [companies, companyPrefix]);

  useEffect(() => {
    if (!company || loading) return;
    if (companyPrefix !== company.issuePrefix) {
      navigate(`/${company.issuePrefix}/command${search}`, { replace: true });
      return;
    }
    const bounce = resolveArchivedCompanyBounce({ matchedCompany: company, selectedCompanyId, companies });
    if (bounce) {
      pushToast({
        title: `${company.name} is archived`,
        body: `Switched to ${bounce.name}.`,
        tone: "info",
        dedupeKey: `archived-company-bounce:${company.id}`,
      });
      setSelectedCompanyId(bounce.id, { source: "route_sync" });
      navigate(`/${bounce.issuePrefix}/command`, { replace: true });
      return;
    }
    if (shouldSyncCompanySelectionFromRoute({ selectionSource, selectedCompanyId, routeCompanyId: company.id })) {
      setSelectedCompanyId(company.id, { source: "route_sync" });
    }
  }, [company, companyPrefix, companies, loading, navigate, pushToast, search, selectedCompanyId, selectionSource, setSelectedCompanyId]);

  if (company) return { kind: "ready", company };
  if (loading) return { kind: "loading" };
  if (companyListUnavailable) return { kind: "unavailable" };
  return companies.length > 0 && companyPrefix ? { kind: "unknown", prefix: companyPrefix } : { kind: "none" };
}
