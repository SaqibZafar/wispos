import type { Agent } from "@paperclipai/shared";
import { dashboardOnboardingOptions } from "@/lib/onboarding-auto-open";
import { ONBOARDING_AGENT_STEP } from "@/lib/onboarding-route";
import { onboardingDraftStorage } from "@/lib/onboarding-state";

/** Where the setup of an organization's agent opens: at the one left unfinished here, or at its first question. */
export const agentSetupOptions = (companyId: string, agents: Agent[] | undefined) =>
  dashboardOnboardingOptions(companyId, agents, onboardingDraftStorage.read()) ?? { companyId, initialStep: ONBOARDING_AGENT_STEP } as const;
