// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { ComponentProps } from "react";
import type { HostAiLoginStatus } from "@paperclipai/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProviderAuthStep } from "./ProviderAuthStep";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  healthGet: vi.fn(),
  startLocalLogin: vi.fn(),
  checkLocalLogin: vi.fn(),
  cancelLocalLogin: vi.fn(),
  connectLocal: vi.fn(),
  authSignal: vi.fn(),
  getHostAiLogin: vi.fn(),
  startHostAiLogin: vi.fn(),
  submitHostAiLoginCode: vi.fn(),
  cancelHostAiLogin: vi.fn(),
  savedKeys: {
    options: [] as Array<{ id: string; label: string; binding: unknown; aiConnection?: unknown }>,
    subscriptions: [] as Array<{ id: string; label: string; binding?: unknown; aiConnection?: unknown }>,
  },
}));

vi.mock("@/api/health", () => ({ healthApi: { get: mocks.healthGet } }));
vi.mock("@/api/ai-connections", () => ({
  aiConnectionsApi: {
    startLocalLogin: mocks.startLocalLogin,
    checkLocalLogin: mocks.checkLocalLogin,
    cancelLocalLogin: mocks.cancelLocalLogin,
    connectLocal: mocks.connectLocal,
    submitLocalLoginCode: vi.fn(),
    list: vi.fn().mockResolvedValue({ currentUserId: "u1", canManageConnections: true, connections: [] }),
    create: vi.fn(),
    setDefault: vi.fn(),
    loginResult: vi.fn(),
  },
}));
vi.mock("@/api/agents", () => ({
  agentsApi: {
    getAdapterAuthSignal: mocks.authSignal,
    getActiveAdapterAuthLoginSession: vi.fn().mockRejectedValue({ status: 404 }),
    getActiveClaudeSetupTokenLoginSession: vi.fn().mockRejectedValue({ status: 404 }),
    cancelClaudeSetupTokenLogin: vi.fn(),
    cancelAdapterAuthLogin: vi.fn(),
    getHostAiLogin: mocks.getHostAiLogin,
    startHostAiLogin: mocks.startHostAiLogin,
    submitHostAiLoginCode: mocks.submitHostAiLoginCode,
    cancelHostAiLogin: mocks.cancelHostAiLogin,
  },
}));
vi.mock("../AgentConfigForm", () => ({ AdapterLoginPanel: () => <div data-testid="mock-adapter-login-panel" /> }));
vi.mock("../onboarding/SavedProviderKeySelect", () => ({
  SavedProviderKeySelect: ({ options = [], value, onChange }: {
    options?: Array<{ id: string; label: string }>;
    value: string;
    onChange: (id: string) => void;
  }) => options.length === 0 ? null : (
    <select aria-label="Saved credential" value={value} onChange={(event) => onChange(event.target.value)}>
      {options.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
      <option value="">New</option>
    </select>
  ),
  useSavedProviderKeys: () => ({
    options: mocks.savedKeys.options,
    subscriptions: mocks.savedKeys.subscriptions,
    loading: false,
    error: false,
    storedLogin: { data: undefined, isPending: false, isError: false, isFetching: false },
  }),
}));

function hostStatus(overrides: Omit<Partial<HostAiLoginStatus>, "signIn"> & { signIn?: Partial<HostAiLoginStatus["signIn"]> } = {}): HostAiLoginStatus {
  const { signIn, ...rest } = overrides;
  return {
    adapterType: "claude_local",
    signedIn: true,
    method: "subscription",
    account: "owner@example.test",
    plan: "Max",
    error: null,
    ...rest,
    signIn: { state: "idle", url: null, acceptsCode: false, error: null, ...signIn },
  };
}

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.savedKeys.options = [];
  mocks.savedKeys.subscriptions = [];
  mocks.healthGet.mockResolvedValue({ status: "ok", deploymentMode: "local_trusted", localAiLoginSupported: true, hostAiLoginSupported: true });
  mocks.authSignal.mockResolvedValue({ status: "present" });
  mocks.startLocalLogin.mockResolvedValue({ sessionId: "isolated-1", expiresAt: "2099-01-01T00:00:00Z" });
  mocks.checkLocalLogin.mockResolvedValue({ status: "sign_in_required", authorizationUrl: "https://example.test/isolated" });
  mocks.cancelLocalLogin.mockResolvedValue({});
  mocks.getHostAiLogin.mockImplementation(async (_company: string, adapterType: HostAiLoginStatus["adapterType"]) => hostStatus({ adapterType }));
  mocks.cancelHostAiLogin.mockImplementation(async (_company: string, adapterType: HostAiLoginStatus["adapterType"]) =>
    hostStatus({ adapterType, signIn: { state: "cancelled" } }));
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
});

type Props = Partial<ComponentProps<typeof ProviderAuthStep>>;

function render(props: Props = {}) {
  flushSync(() => {
    root.render(
      <QueryClientProvider client={client}>
        <ProviderAuthStep
          companyId="company-1"
          adapterType="claude_local"
          environmentId="env-local"
          canLogin={false}
          localEnvironment
          onBack={() => {}}
          onConnected={() => {}}
          {...props}
        />
      </QueryClientProvider>,
    );
  });
}

function button(label: string) {
  return Array.from(host.querySelectorAll("button")).find(
    (candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent?.trim()) === label,
  );
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

describe("ProviderAuthStep on a PC whose own sign-in agents use", () => {
  it.each(["claude_local", "codex_local"] as const)("shows the %s sign-in on this PC and waits for the person to use it", async (adapterType) => {
    const onConnected = vi.fn();
    render({ adapterType, onConnected });

    await vi.waitFor(() => expect(host.textContent).toContain("owner@example.test"));
    await settle();
    expect(mocks.startLocalLogin).not.toHaveBeenCalled();
    expect(mocks.authSignal).not.toHaveBeenCalled();
    expect(onConnected).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("does not support browser sign-in");

    const use = button("Use this account")!;
    expect(use.disabled).toBe(false);
    flushSync(() => use.click());
    await vi.waitFor(() => expect(onConnected).toHaveBeenCalledOnce());
    expect(onConnected).toHaveBeenCalledWith({ env: {}, usesHostLogin: true });
  });

  it("keeps Use this account disabled until the PC is signed in, then moves on by itself after a sign-in from the card", async () => {
    mocks.getHostAiLogin.mockResolvedValue(hostStatus({ signedIn: false, account: null, plan: null }));
    mocks.startHostAiLogin.mockResolvedValue(hostStatus({ signedIn: false, account: null, signIn: { state: "running", url: "https://claude.ai/oauth", acceptsCode: true } }));
    const onConnected = vi.fn();
    const onPhaseChange = vi.fn();
    const onOAuthEvent = vi.fn();
    render({ onConnected, onPhaseChange, onOAuthEvent });

    await vi.waitFor(() => expect(host.textContent).toContain("Claude isn’t signed in on this PC yet"));
    expect(button("Use this account")?.disabled).toBe(true);

    mocks.getHostAiLogin.mockResolvedValue(hostStatus({ signIn: { state: "succeeded" } }));
    flushSync(() => button("Sign in")!.click());
    await vi.waitFor(() => expect(host.textContent).toContain("Waiting for Claude"));
    expect(mocks.startHostAiLogin).toHaveBeenCalledWith("company-1", "claude_local");
    expect(onPhaseChange).toHaveBeenCalledWith("waiting");
    expect(onOAuthEvent).toHaveBeenCalledWith("started", expect.any(String));

    await vi.waitFor(() => expect(onConnected).toHaveBeenCalledOnce(), { timeout: 4000 });
    expect(onConnected).toHaveBeenCalledWith({ env: {}, usesHostLogin: true });
    expect(onOAuthEvent).toHaveBeenCalledWith("connected", expect.any(String));
    await settle();
    expect(onConnected).toHaveBeenCalledOnce();
  });

  it("does not move on by itself for a sign-in that finished before this screen opened", async () => {
    mocks.getHostAiLogin.mockResolvedValue(hostStatus({ signIn: { state: "succeeded" } }));
    const onConnected = vi.fn();
    render({ onConnected });
    await vi.waitFor(() => expect(button("Use this account")?.disabled).toBe(false));
    await settle();
    expect(onConnected).not.toHaveBeenCalled();
  });

  it("shows the loading card while health loads and never starts the isolated sign-in or continues on its own", async () => {
    let answer!: (value: unknown) => void;
    mocks.healthGet.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const onConnected = vi.fn();
    render({ onConnected });
    await settle();

    expect(host.querySelector('[role="status"][aria-label="Preparing the sign-in"]')).not.toBeNull();
    expect(button("Use this account")).toBeUndefined();
    expect(mocks.startLocalLogin).not.toHaveBeenCalled();
    expect(onConnected).not.toHaveBeenCalled();

    answer({ status: "ok", deploymentMode: "local_trusted", localAiLoginSupported: true, hostAiLoginSupported: true });
    await vi.waitFor(() => expect(host.textContent).toContain("owner@example.test"));
    await settle();
    expect(mocks.startLocalLogin).not.toHaveBeenCalled();
    expect(onConnected).not.toHaveBeenCalled();
  });

  it("lets the person retry after a failed hire", async () => {
    const onConnected = vi.fn();
    render({ onConnected });
    await vi.waitFor(() => expect(button("Use this account")?.disabled).toBe(false));
    flushSync(() => button("Use this account")!.click());
    await vi.waitFor(() => expect(onConnected).toHaveBeenCalledTimes(1));

    render({ onConnected, externalError: "The environment test failed." });
    expect(host.textContent).toContain("The environment test failed.");
    expect(button("Use this account")?.disabled).toBe(false);
    flushSync(() => button("Use this account")!.click());
    await vi.waitFor(() => expect(onConnected).toHaveBeenCalledTimes(2));
  });

  it("exposes the main action through onPrimarySubmitRef", async () => {
    const onConnected = vi.fn();
    const ref = { current: null as (() => void) | null };
    render({ onConnected, onPrimarySubmitRef: ref });
    await vi.waitFor(() => expect(ref.current).not.toBeNull());
    ref.current!();
    await vi.waitFor(() => expect(onConnected).toHaveBeenCalledWith({ env: {}, usesHostLogin: true }));
  });

  it("cancels a running sign-in when the person switches to an API key", async () => {
    mocks.getHostAiLogin.mockResolvedValue(hostStatus({ signedIn: false, signIn: { state: "running", url: "https://claude.ai/oauth" } }));
    const onOAuthEvent = vi.fn();
    render({ onOAuthEvent });
    await vi.waitFor(() => expect(host.textContent).toContain("Waiting for Claude"));

    flushSync(() => button("Use API key instead")!.click());
    await vi.waitFor(() => expect(mocks.cancelHostAiLogin).toHaveBeenCalledWith("company-1", "claude_local"));
    expect(onOAuthEvent).toHaveBeenCalledWith("abandoned", expect.any(String));
    expect(host.querySelector('input[aria-label="API key"]')).not.toBeNull();
  });

  it.each(["Back", "Use API key instead"])("cancels a sign-in that is still starting when the person presses %s", async (label) => {
    mocks.getHostAiLogin.mockResolvedValue(hostStatus({ signedIn: false, account: null, plan: null }));
    mocks.startHostAiLogin.mockReturnValue(new Promise(() => {}));
    render();
    await vi.waitFor(() => expect(host.textContent).toContain("isn’t signed in on this PC yet"));
    flushSync(() => button("Sign in")!.click());
    await settle();
    expect(host.textContent).toContain("Opening the sign-in page…");
    flushSync(() => button(label)!.click());
    await vi.waitFor(() => expect(mocks.cancelHostAiLogin).toHaveBeenCalledWith("company-1", "claude_local"));
  });

  it("cancels a starting sign-in when the provider changes", async () => {
    mocks.getHostAiLogin.mockImplementation(async (_company: string, adapterType: HostAiLoginStatus["adapterType"]) =>
      hostStatus({ adapterType, signedIn: false }));
    mocks.startHostAiLogin.mockReturnValue(new Promise(() => {}));
    render();
    await vi.waitFor(() => expect(host.textContent).toContain("isn’t signed in on this PC yet"));
    flushSync(() => button("Sign in")!.click());
    await settle();
    expect(host.textContent).toContain("Opening the sign-in page…");
    render({ adapterType: "codex_local" });
    await vi.waitFor(() => expect(mocks.cancelHostAiLogin).toHaveBeenCalledWith("company-1", "claude_local"));
  });

  it.each(["loading", "failed"] as const)("does not continue on its own while the environment is %s", async (environmentStatus) => {
    const onConnected = vi.fn();
    render({ onConnected, localEnvironment: false, environmentStatus });
    await settle();
    expect(Boolean(host.querySelector('[role="status"][aria-label="Preparing the sign-in"]'))).toBe(environmentStatus === "loading");
    expect(mocks.authSignal).not.toHaveBeenCalled();
    expect(onConnected).not.toHaveBeenCalled();
  });

  it("does not continue on its own when it could not learn how this PC signs in", async () => {
    mocks.healthGet.mockRejectedValue(new Error("Server error"));
    const onConnected = vi.fn();
    render({ onConnected });
    await vi.waitFor(() => expect(host.textContent).toContain("Could not prepare sign-in"));
    await settle();
    expect(mocks.authSignal).not.toHaveBeenCalled();
    expect(onConnected).not.toHaveBeenCalled();
  });

  it("asks for a new sign-in when the provider refused this PC's", async () => {
    render({ hostLoginRefused: true });
    await vi.waitFor(() => expect(button("Sign in again")).toBeDefined());
  });

  it("cancels the previous provider's running sign-in when the provider changes", async () => {
    mocks.getHostAiLogin.mockImplementation(async (_company: string, adapterType: HostAiLoginStatus["adapterType"]) =>
      adapterType === "claude_local"
        ? hostStatus({ signedIn: false, signIn: { state: "running" } })
        : hostStatus({ adapterType }));
    render({ adapterType: "claude_local" });
    await vi.waitFor(() => expect(host.textContent).toContain("Waiting for Claude"));

    render({ adapterType: "codex_local" });
    await vi.waitFor(() => expect(mocks.cancelHostAiLogin).toHaveBeenCalledWith("company-1", "claude_local"));
    await vi.waitFor(() => expect(host.textContent).toContain("Codex is signed in on this PC"));
  });

  it("keeps a saved subscription in New Agent and offers the PC's sign-in for a new one", async () => {
    mocks.savedKeys.subscriptions = [{
      id: "sub-1",
      label: "Saved Claude subscription",
      aiConnection: { provider: "anthropic", method: "subscription", mode: "responsible_user" },
    }];
    const onConnected = vi.fn();
    render({ allowSavedCredentials: true, onConnected });
    await settle();
    expect(button("Use saved subscription")?.disabled).toBe(false);
    expect(mocks.getHostAiLogin).not.toHaveBeenCalled();

    const select = host.querySelector("select")!;
    flushSync(() => {
      select.value = "";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await vi.waitFor(() => expect(button("Use this account")?.disabled).toBe(false));
    expect(mocks.startLocalLogin).not.toHaveBeenCalled();
  });

  it("says plainly that Grok needs an API key here", async () => {
    render({ adapterType: "grok_local" });
    await vi.waitFor(() => expect(host.textContent).toContain("Grok’s browser sign-in isn’t available on Windows yet. Use an API key instead."));
    expect(mocks.startLocalLogin).not.toHaveBeenCalled();
    expect(mocks.getHostAiLogin).not.toHaveBeenCalled();
    expect(button("Use API key instead")).toBeDefined();
  });

  it("leaves Antigravity's Google sign-in as it is", async () => {
    mocks.checkLocalLogin.mockResolvedValue({ status: "sign_in_required", authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=x" });
    render({ adapterType: "antigravity_runtime" });
    await vi.waitFor(() => expect(mocks.startLocalLogin).toHaveBeenCalledWith("company-1", expect.objectContaining({ provider: "google" })));
    expect(mocks.getHostAiLogin).not.toHaveBeenCalled();
  });

  it("keeps the isolated sign-in on machines without host login", async () => {
    mocks.healthGet.mockResolvedValue({ status: "ok", deploymentMode: "local_trusted", localAiLoginSupported: true });
    render();
    await vi.waitFor(() => expect(mocks.startLocalLogin).toHaveBeenCalled());
    expect(mocks.getHostAiLogin).not.toHaveBeenCalled();
    expect(button("Use this account")).toBeUndefined();
  });
});

describe("ProviderAuthStep account dialogs on such a PC", () => {
  const managed = (extra: { onUseHostLogin?: () => void } = {}) => ({
    intent: {
      provider: "anthropic" as const,
      method: "subscription" as const,
      name: "My Claude",
      ownership: "personal" as const,
      agentIds: [],
      allAgents: true,
    },
    onComplete: vi.fn(),
    ...extra,
  });

  it("uses the host's own handler and keeps a button even when the inline card hides the footer", async () => {
    const onUseHostLogin = vi.fn();
    const account = managed({ onUseHostLogin });
    render({ managedAccount: account, hideFooterOnInlineSubscription: true, hideBackButton: true });
    await vi.waitFor(() => expect(button("Use this account")?.disabled).toBe(false));
    flushSync(() => button("Use this account")!.click());
    expect(onUseHostLogin).toHaveBeenCalledOnce();
    expect(account.onComplete).not.toHaveBeenCalled();
    expect(mocks.connectLocal).not.toHaveBeenCalled();
    expect(mocks.startLocalLogin).not.toHaveBeenCalled();
  });

  it("says what to do instead of showing an account that cannot help", async () => {
    render({ managedAccount: { ...managed(), hostLoginNote: "Use an API key instead of this PC." }, hideFooterOnInlineSubscription: true, hideBackButton: true, onBack: vi.fn() });
    await vi.waitFor(() => expect(host.textContent).toContain("Use an API key instead of this PC."));
    expect(button("Done")).toBeUndefined();
    expect(host.textContent).not.toContain("Your agents use the same account");
    expect(mocks.getHostAiLogin).not.toHaveBeenCalled();
    expect(button("Use API key instead")).toBeDefined();
  });

  it("offers Done when the host has nothing to do with the PC's sign-in", async () => {
    const onBack = vi.fn();
    render({ managedAccount: managed(), hideFooterOnInlineSubscription: true, hideBackButton: true, onBack });
    await vi.waitFor(() => expect(host.textContent).toContain("owner@example.test"));
    const done = button("Done")!;
    expect(done.disabled).toBe(false);
    flushSync(() => done.click());
    expect(onBack).toHaveBeenCalledOnce();
  });
});
