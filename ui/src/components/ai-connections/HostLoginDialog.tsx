import { useEffect, useRef } from "react";
import type { HostAiLoginAdapterType } from "@paperclipai/shared";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ANALYTICS_MASK_CLASS } from "@/lib/analytics/privacy";
import { cn } from "@/lib/utils";
import { HostLoginCard, hostLoginToolName } from "../host-login/HostLoginCard";
import { useHostAiLogin } from "../host-login/useHostAiLogin";

/** The shared PC sign-in card in a dialog, for screens that only point at it. */
export function HostLoginDialog({ companyId, adapterType, open, onOpenChange, refused, onSignedIn }: {
  companyId: string;
  adapterType: HostAiLoginAdapterType;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  refused?: boolean;
  /** A sign-in started in this dialog finished. */
  onSignedIn?: () => void;
}) {
  const login = useHostAiLogin(companyId, adapterType, open);
  const running = login.status?.signIn.state === "running";
  const { signedInHere } = login;
  // Only a sign-in started and seen running while open counts; reopening after one must not report it again.
  const sawRunning = useRef(false);
  useEffect(() => {
    if (!open) sawRunning.current = false;
    else if (running) sawRunning.current = true;
    else if (sawRunning.current && signedInHere) {
      sawRunning.current = false;
      onSignedIn?.();
    }
  }, [open, running, signedInHere, onSignedIn]);
  const tool = hostLoginToolName(adapterType);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn("max-h-(--sz-85vh) overflow-y-auto sm:max-w-xl", ANALYTICS_MASK_CLASS)}>
        <DialogHeader>
          <DialogTitle>{tool} on this PC</DialogTitle>
          <DialogDescription>Agents on this PC use the {tool} sign-in you already have.</DialogDescription>
        </DialogHeader>
        <HostLoginCard adapterType={adapterType} login={login} refused={refused} />
      </DialogContent>
    </Dialog>
  );
}
