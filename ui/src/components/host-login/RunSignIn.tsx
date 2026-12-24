import { useCallback, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { isHostAiLoginAdapterType } from "@paperclipai/shared";
import { companyAgentsQuery } from "@/lib/company-agents-query";
import { HostLoginDialog } from "../ai-connections/HostLoginDialog";
import { Button } from "../ui/button";
import { useAgentsCanUseHostLogin } from "./agentHostLogin";
import { hostLoginToolName } from "./HostLoginCard";

/**
 * The way on after a run whose sign-in the provider refused. An agent on the
 * Claude Code or Codex sign-in of this PC renews that one here; `children` is
 * the way for every other agent.
 */
export function RunSignIn({ companyId, agentId, children }: { companyId: string; agentId: string; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const agents = useQuery(companyAgentsQuery(companyId));
  const agent = agents.data?.find((other) => other.id === agentId);
  const adapterType = agent && !agent.runtimeConfig?.aiConnection && isHostAiLoginAdapterType(agent.adapterType) ? agent.adapterType : null;
  const usesHostLogin = useAgentsCanUseHostLogin(companyId, agent && adapterType ? [agent] : [], adapterType !== null);
  if (agents.isPending || (adapterType && usesHostLogin === undefined)) return null;
  if (!adapterType || !usesHostLogin) return <>{children}</>;
  return <>
    <Button variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={() => setOpen(true)}>Sign in to {hostLoginToolName(adapterType)}</Button>
    <HostLoginDialog companyId={companyId} adapterType={adapterType} refused open={open} onOpenChange={setOpen} onSignedIn={close} />
  </>;
}
