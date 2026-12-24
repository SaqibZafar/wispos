// @vitest-environment jsdom
import type { Agent } from "@paperclipai/shared";
import { afterEach, describe, expect, it } from "vitest";
import { onboardingDraftStorage } from "@/lib/onboarding-state";
import { agentSetupOptions } from "./setup-options";

const agent = (fields: Partial<Agent>) => ({ id: "agent-ceo", companyId: "company-1", status: "paused", pauseReason: "setup", ...fields }) as Agent;
const leaveDraft = (fields: object) => onboardingDraftStorage.write(JSON.stringify({ createdCompanyId: "company-1", setupAgentId: "agent-ceo", step: 4, ...fields }));

afterEach(() => onboardingDraftStorage.clear());

describe("where the agent setup opens", () => {
  it("carries on with the agent left unfinished in this browser", () => {
    leaveDraft({});
    expect(agentSetupOptions("company-1", [agent({})])).toEqual({ companyId: "company-1", initialStep: 4 });
  });

  it("starts at the first question otherwise", () => {
    const start = { companyId: "company-1", initialStep: 3 };
    expect(agentSetupOptions("company-1", undefined)).toEqual(start);
    expect(agentSetupOptions("company-1", [])).toEqual(start);
    leaveDraft({ createdCompanyId: "company-2" });
    expect(agentSetupOptions("company-1", [agent({})])).toEqual(start);
    leaveDraft({});
    expect(agentSetupOptions("company-1", [agent({ status: "idle", pauseReason: null })])).toEqual(start);
  });
});
