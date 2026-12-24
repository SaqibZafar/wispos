// @vitest-environment jsdom

import { useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CompanyProvider } from "../context/CompanyContext";
import { DialogProvider, useDialog } from "../context/DialogContext";
import { onboardingDraftStorage } from "../lib/onboarding-state";
import { OnboardingWizard } from "./OnboardingWizard";

const COMPANY = { id: "company-pc", name: "Owner Co", issuePrefix: "OWN", status: "active" };
const OLD_BINDING = { provider: "anthropic", method: "subscription", mode: "responsible_user" };
// The owner's paused draft CEO, saved by an earlier attempt with a connection and a stored login.
const DRAFT_CEO = {
  id: "agent-ceo",
  companyId: COMPANY.id,
  name: "CEO",
  role: "ceo",
  status: "paused",
  pauseReason: "setup",
  adapterType: "claude_local",
  adapterConfig: { env: { CLAUDE_CODE_OAUTH_TOKEN: { type: "plain", value: "stale" } } },
  runtimeConfig: { aiConnection: OLD_BINDING },
  metadata: { setupAdapterPending: false },
};
const LOCAL_ENV = {
  id: "env-local", companyId: COMPANY.id, name: "Local", driver: "local", status: "active", config: {},
  metadata: { defaultForInstance: true },
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

interface RecordedCall {
  method: string;
  pathname: string;
  body: Record<string, unknown> | null;
}

const originalFetch = window.fetch;
const originalDraftStorage = { ...onboardingDraftStorage };
const originalActEnvironment = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function waitFor<T>(read: () => T | null | undefined | false, label: string): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}: ${document.body.textContent?.slice(0, 600)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function button(label: string) {
  return [...document.querySelectorAll("button")]
    .find((candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent?.trim()) === label);
}

function OpenOnConnectStep() {
  const { openOnboarding } = useDialog();
  useEffect(() => {
    openOnboarding({ initialStep: 4, companyId: COMPANY.id });
  }, [openOnboarding]);
  return null;
}

function mountWizard() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  root.render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <CompanyProvider>
          <DialogProvider>
            <OpenOnConnectStep />
            <OnboardingWizard />
          </DialogProvider>
        </CompanyProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

// The same agent after it was hired with an API key.
const HIRED_CEO = {
  ...DRAFT_CEO, status: "idle", pauseReason: null, adapterConfig: { env: {} },
  runtimeConfig: { aiConnection: { provider: "anthropic", method: "api_key", mode: "responsible_user" }, heartbeat: { enabled: true } },
};

function createFetchMock(options: { failTest?: boolean; hired?: boolean; warning?: string; environmentsDelayMs?: number } = {}) {
  const agent = options.hired ? HIRED_CEO : DRAFT_CEO;
  const calls: RecordedCall[] = [];
  const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : null;
    calls.push({ method, pathname: url.pathname, body });

    if (url.pathname.endsWith("/health")) {
      return json({ status: "ok", deploymentMode: "local_trusted", localAiLoginSupported: true, hostAiLoginSupported: true });
    }
    if (url.pathname.endsWith("/adapters/claude_local/host-login")) {
      return json({
        adapterType: "claude_local", signedIn: true, method: "subscription", account: "owner@example.test", plan: "Max", error: null,
        signIn: { state: "idle", url: null, acceptsCode: false, error: null },
      });
    }
    if (url.pathname.endsWith("/claude-oauth-token-status")) return json({ error: "not found" }, 404);
    if (url.pathname.endsWith("/ai-connections")) return json({ currentUserId: "user-1", canManageConnections: true, connections: [] });
    if (url.pathname.endsWith("/test-environment") && method === "POST") {
      return json(options.failTest
        ? { adapterType: "claude_local", status: "fail", testedAt: new Date().toISOString(), checks: [{ code: "claude_auth", level: "error", message: "Claude is not signed in." }] }
        : options.warning
        ? { adapterType: "claude_local", status: "warn", testedAt: new Date().toISOString(), checks: [{ code: options.warning, level: "warn", message: "Login is required." }] }
        : { adapterType: "claude_local", status: "pass", testedAt: new Date().toISOString(), checks: [] });
    }
    if (url.pathname.endsWith("/agent-hires") && method === "POST") {
      return json({ agent: { ...DRAFT_CEO, status: "idle", pauseReason: null, adapterConfig: body?.adapterConfig ?? {}, runtimeConfig: body?.runtimeConfig ?? {} } }, 201);
    }
    if (url.pathname.endsWith("/agents")) return json(method === "POST" ? DRAFT_CEO : []);
    if (url.pathname.includes(`/agents/${DRAFT_CEO.id}`)) return json(method === "PATCH" ? { ...agent, ...body } : agent);
    if (url.pathname.endsWith("/secrets") || url.pathname.endsWith("/me/user-secrets")) return json([]);
    if (url.pathname.endsWith("/auth-signal")) return json({ status: "present" });
    if (url.pathname.endsWith("/environments")) {
      if (options.environmentsDelayMs) await new Promise((resolve) => setTimeout(resolve, options.environmentsDelayMs));
      return json([LOCAL_ENV]);
    }
    if (url.pathname.endsWith("/environments/capabilities")) return json({ sandboxProviders: {} });
    if (url.pathname.endsWith("/models")) return json([]);
    if (url.pathname.endsWith("/adapters")) {
      return json([{
        type: "claude_local", label: "Claude Code", defaultRunner: "legacy", source: "builtin",
        modelsCount: 0, loaded: true, disabled: false, supportedRunners: ["legacy"],
        capabilities: { supportsInstructionsBundle: true, supportsSkills: true, supportsLocalAgentJwt: true, requiresMaterializedRuntimeSkills: false, supportsAcp: true },
      }]);
    }
    if (url.pathname.endsWith("/companies")) return json([COMPANY]);
    return json({});
  }) as typeof window.fetch;
  return { fetchMock, calls };
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  // Reopening the app halfway: the company and its paused draft CEO already exist.
  let draft: string | null = JSON.stringify({
    createdCompanyId: COMPANY.id, agentName: "CEO", step: 4, setupAgentId: DRAFT_CEO.id,
    adapterType: "claude_local", credentialMode: "subscription",
  });
  onboardingDraftStorage.read = () => draft;
  onboardingDraftStorage.write = (value) => { draft = value; };
  onboardingDraftStorage.clear = () => { draft = null; };
});

afterEach(() => {
  root?.unmount();
  root = null;
  container?.remove();
  container = null;
  document.body.innerHTML = "";
  window.fetch = originalFetch;
  Object.assign(onboardingDraftStorage, originalDraftStorage);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = originalActEnvironment;
});

const enabledButton = (label: string) => () => {
  const candidate = button(label);
  return candidate && !candidate.disabled ? candidate : null;
};

describe("OnboardingWizard with the sign-in already on this PC", () => {
  it("resumes the draft CEO and hires it with no AI connection and no stored login", async () => {
    const { fetchMock, calls } = createFetchMock();
    window.fetch = fetchMock;
    mountWizard();

    (await waitFor(() => button("Claude"), "the Claude tile")).click();
    const use = await waitFor(enabledButton("Use this account"), "Use this account");
    expect(document.body.textContent).toContain("owner@example.test");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(calls.some((call) => call.pathname.endsWith("/agent-hires"))).toBe(false);
    expect(calls.some((call) => call.pathname.includes("/ai-connections/local"))).toBe(false);

    use.click();
    const hire = await waitFor(() => calls.find((call) => call.method === "POST" && call.pathname.endsWith("/agent-hires")), "the hire call");
    const test = calls.find((call) => call.method === "POST" && call.pathname.endsWith("/test-environment"));
    expect(test).toBeTruthy();
    expect(test!.body).not.toHaveProperty("aiConnection");
    expect((test!.body?.adapterConfig as { env?: Record<string, unknown> }).env ?? {}).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
    expect(hire.body?.setupAgentId).toBe(DRAFT_CEO.id);
    expect(hire.body?.runtimeConfig).not.toHaveProperty("aiConnection");
    expect(hire.body).not.toHaveProperty("applyStoredClaudeLogin");
    expect((hire.body?.adapterConfig as { env?: Record<string, unknown> }).env ?? {}).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
    expect(calls.some((call) => call.pathname.endsWith("/claude-oauth-token-status"))).toBe(false);
  }, 20_000);

  it("after a failed test, points to this PC's sign-in, keeps retry, and clears the old connection from the draft", async () => {
    const { fetchMock, calls } = createFetchMock({ failTest: true });
    window.fetch = fetchMock;
    mountWizard();

    (await waitFor(() => button("Claude"), "the Claude tile")).click();
    const use = await waitFor(enabledButton("Use this account"), "Use this account");
    const pressedAt = calls.length;
    use.click();
    await waitFor(() => document.body.textContent?.includes("If authentication fails, sign in to Claude above or use an API key."), "the hint");
    expect(document.body.textContent).not.toContain("connect your subscription in the browser above");

    const draftSave = await waitFor(
      () => calls.slice(pressedAt).find((call) => call.method === "PATCH" && call.pathname.includes(`/agents/${DRAFT_CEO.id}`) && call.body?.runtimeConfig),
      "the draft save",
    );
    expect(draftSave.body?.runtimeConfig).not.toHaveProperty("aiConnection");

    const tests = calls.filter((call) => call.method === "POST" && call.pathname.endsWith("/test-environment")).length;
    (await waitFor(enabledButton("Use this account"), "Use this account after the failure")).click();
    await waitFor(() => calls.filter((call) => call.method === "POST" && call.pathname.endsWith("/test-environment")).length > tests, "the retried test");
    expect(calls.some((call) => call.pathname.endsWith("/agent-hires"))).toBe(false);
  }, 20_000);

  it.each(["reopened with the agent already hired", "after Back"])("moves an agent hired with an API key to this PC's sign-in: %s", async (how) => {
    onboardingDraftStorage.write(JSON.stringify({
      createdCompanyId: COMPANY.id, agentName: "CEO", step: 4, createdAgentId: HIRED_CEO.id,
      adapterType: "claude_local", credentialMode: how === "after Back" ? "api" : "subscription",
    }));
    const { fetchMock, calls } = createFetchMock({ hired: true });
    window.fetch = fetchMock;
    mountWizard();

    (await waitFor(() => button("Claude"), "the Claude tile")).click();
    (await waitFor(enabledButton("Use this account"), "Use this account")).click();
    const update = await waitFor(
      () => calls.find((call) => call.method === "PATCH" && call.pathname.includes(`/agents/${HIRED_CEO.id}`)), "the agent update");
    expect(update.body?.runtimeConfig).toMatchObject({ aiConnection: null, heartbeat: { enabled: true } });
    expect(calls.some((call) => call.pathname.endsWith("/agent-hires"))).toBe(false);
  }, 20_000);

  it("does not hire an agent when the provider refuses this PC's sign-in, and asks for a new one", async () => {
    const { fetchMock, calls } = createFetchMock({ warning: "claude_hello_probe_auth_required" });
    window.fetch = fetchMock;
    mountWizard();

    (await waitFor(() => button("Claude"), "the Claude tile")).click();
    (await waitFor(enabledButton("Use this account"), "Use this account")).click();
    await waitFor(() => button("Sign in again"), "Sign in again");
    expect(document.body.textContent).toContain("The provider turned the Claude sign-in on this PC away.");
    expect(calls.some((call) => call.pathname.endsWith("/agent-hires"))).toBe(false);
  }, 20_000);

  it("waits for the environment before it uses a sign-in, even with a runner restored from the draft", async () => {
    const { fetchMock, calls } = createFetchMock({ environmentsDelayMs: 1_500 });
    window.fetch = fetchMock;
    mountWizard();

    (await waitFor(() => button("Claude"), "the Claude tile")).click();
    await waitFor(enabledButton("Use this account"), "Use this account");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(calls.some((call) => call.pathname.endsWith("/test-environment"))).toBe(false);
    expect(calls.some((call) => call.pathname.endsWith("/agent-hires"))).toBe(false);
  }, 20_000);
});
