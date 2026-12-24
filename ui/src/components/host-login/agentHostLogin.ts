import { useQuery } from "@tanstack/react-query";
import { isHostAiLoginAdapterType, type Agent, type HostAiLoginAdapterType } from "@paperclipai/shared";
import { instanceSettingsApi } from "@/api/instanceSettings";
import { companyEnvironmentsQuery } from "@/lib/company-environments-query";
import { queryKeys } from "@/lib/queryKeys";
import { useHostAiLoginSupported } from "./useHostAiLogin";

type HostLoginAgent = Pick<Agent, "adapterType" | "adapterConfig"> & Partial<Pick<Agent, "defaultEnvironmentId">>;

/** Variables that point the CLI at another login. The server keeps the same list in agent-ai-connection-default.ts. */
const OWN_LOGIN_ENV: Record<HostAiLoginAdapterType, readonly string[]> = {
  claude_local: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CONFIG_DIR", "ANTHROPIC_BASE_URL",
    "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"],
  codex_local: ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_HOME", "OPENAI_BASE_URL"],
};

function isSet(value: unknown): boolean {
  if (typeof value === "string") return value.trim() !== "";
  if (!value || typeof value !== "object") return false;
  const binding = value as { type?: unknown; value?: unknown };
  return binding.type !== "plain" || (typeof binding.value === "string" && binding.value.trim() !== "");
}

/** The agent's own settings give Claude Code or Codex another login than the one on this PC. */
function hasOwnLogin({ adapterType, adapterConfig }: HostLoginAgent): boolean {
  const env = adapterConfig?.env;
  if (!isHostAiLoginAdapterType(adapterType) || !env || typeof env !== "object") return false;
  return OWN_LOGIN_ENV[adapterType].some((key) => isSet((env as Record<string, unknown>)[key]));
}

/**
 * Whether every one of these agents uses the sign-in on this PC once it has no
 * AI connection: Claude Code or Codex itself, not Paperclip Runner, running on
 * this PC and without a login of its own. The server refuses the first two
 * otherwise. Undefined until that is known.
 */
export function useAgentsCanUseHostLogin(companyId: string | null | undefined, agents: readonly HostLoginAgent[], enabled = true): boolean | undefined {
  const eligible = agents.length > 0 && agents.every((agent) => isHostAiLoginAdapterType(agent.adapterType) && !hasOwnLogin(agent));
  const supported = useHostAiLoginSupported(eligible ? agents[0]!.adapterType : "", enabled);
  const active = enabled && supported === true;
  const inherits = agents.some((agent) => !agent.defaultEnvironmentId);
  const settings = useQuery({ queryKey: queryKeys.instance.settings, queryFn: () => instanceSettingsApi.get(), enabled: active && inherits });
  const environmentIds = agents.map((agent) => agent.defaultEnvironmentId || settings.data?.defaultEnvironmentId || null);
  const environments = useQuery(companyEnvironmentsQuery(companyId, { enabled: active && environmentIds.some(Boolean) }));
  if (!supported) return supported;
  if (inherits && !settings.data) return undefined;
  if (environmentIds.every((id) => !id)) return true;
  if (!environments.data) return undefined;
  return environmentIds.every((id) => !id || environments.data.find((environment) => environment.id === id)?.driver === "local");
}
