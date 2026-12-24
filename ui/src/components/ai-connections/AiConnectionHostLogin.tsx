import type { HostAiLoginAdapterType } from "@paperclipai/shared";
import { HostLoginCard } from "../host-login/HostLoginCard";
import { useHostAiLogin } from "../host-login/useHostAiLogin";

/** Who is signed in on this PC, shown while an agent uses that sign-in instead of a connection. */
export function AiConnectionHostLogin({ companyId, adapterType, disabled }: {
  companyId: string;
  adapterType: HostAiLoginAdapterType;
  disabled?: boolean;
}) {
  const login = useHostAiLogin(companyId, adapterType, true);
  return <HostLoginCard adapterType={adapterType} login={login} disabled={disabled} />;
}
