// @vitest-environment jsdom
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent, HostAiLoginStatus } from "@paperclipai/shared";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ToastProvider } from "../context/ToastContext";
import { AgentConfigForm } from "./AgentConfigForm";
import { aiConnectionsApi } from "../api/ai-connections";
import type { AdapterConfigFieldsProps } from "../adapters/types";
import { queryKeys } from "../lib/queryKeys";

const mockAgentsApi = vi.hoisted(() => ({
  get: vi.fn(),
  adapterModels: vi.fn(),
  detectModel: vi.fn(),
  list: vi.fn(),
  testEnvironment: vi.fn(),
  qualifyRunner: vi.fn(),
  startAdapterAuthLogin: vi.fn(),
  getAdapterAuthLoginStatus: vi.fn(),
  getActiveAdapterAuthLoginSession: vi.fn(),
  cancelAdapterAuthLogin: vi.fn(),
  startClaudeSetupTokenLogin: vi.fn(),
  getClaudeSetupTokenLoginStatus: vi.fn(),
  getActiveClaudeSetupTokenLoginSession: vi.fn(),
  getClaudeSetupTokenLoginPrompt: vi.fn(),
  submitClaudeSetupTokenBrowserCode: vi.fn(),
  completeClaudeSetupTokenLogin: vi.fn(),
  cancelClaudeSetupTokenLogin: vi.fn(),
  getClaudeOAuthTokenStatus: vi.fn(),
  getHostAiLogin: vi.fn(),
}));

const mockEnvironmentsApi = vi.hoisted(() => ({
  list: vi.fn(),
  capabilities: vi.fn(),
  probe: vi.fn(),
}));

const mockInstanceSettingsApi = vi.hoisted(() => ({
  get: vi.fn(),
  getExperimental: vi.fn(),
  getGeneral: vi.fn(),
}));

const mockSecretsApi = vi.hoisted(() => ({
  list: vi.fn(),
  listProposals: vi.fn(),
  listUserSecretDefinitions: vi.fn(async () => [] as unknown[]),
}));

const mockAdaptersApi = vi.hoisted(() => ({
  list: vi.fn(async () => [
    { type: "claude_local", supportedRunners: ["legacy", "paperclip"], defaultRunner: "legacy" },
  ]),
}));

vi.mock("../api/agents", () => ({ agentsApi: mockAgentsApi }));
vi.mock("../api/grokBot", () => ({
  grokBotApi: { connection: async () => ({ enabled: true, canConfigureConnection: true, binding: null }) },
}));
vi.mock("../api/adapters", () => ({ adaptersApi: mockAdaptersApi }));
vi.mock("../api/environments", () => ({ environmentsApi: mockEnvironmentsApi }));
vi.mock("../api/instanceSettings", () => ({ instanceSettingsApi: mockInstanceSettingsApi }));
vi.mock("../api/secrets", () => ({ secretsApi: mockSecretsApi }));
vi.mock("../lib/clipboard", () => ({ copyTextToClipboard: vi.fn() }));
vi.mock("../context/CompanyContext", () => ({
  useCompany: () => ({
    companies: [{ id: "company-1", name: "Paperclip", issuePrefix: "CO" }],
    selectedCompanyId: "company-1",
    selectedCompany: { id: "company-1", name: "Paperclip", issuePrefix: "CO" },
    selectionSource: "bootstrap",
    loading: false,
    error: null,
    setSelectedCompanyId: vi.fn(),
    reloadCompanies: vi.fn(),
    createCompany: vi.fn(),
  }),
}));
vi.mock("../adapters", () => ({
  getUIAdapter: (type: string) => ({
    type,
    label: type,
    ConfigFields: (_props: AdapterConfigFieldsProps) => <div data-testid="adapter-config-fields" />,
    buildAdapterConfig: (values: { model?: string }) => ({ model: values.model || undefined }),
    parseStdoutLine: () => [],
  }),
}));
vi.mock("../adapters/use-adapter-capabilities", () => ({
  useAdapterCapabilities: () => () => ({
    supportsInstructionsBundle: true,
    supportsSkills: true,
    supportsLocalAgentJwt: true,
    requiresMaterializedRuntimeSkills: false,
    supportsAcp: true,
  }),
}));
vi.mock("../adapters/use-disabled-adapters", () => ({ useDisabledAdaptersSync: () => [] }));
vi.mock("./MarkdownEditor", () => ({
  MarkdownEditor: ({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder?: string }) => (
    <textarea aria-label={placeholder ?? "Markdown"} value={value} onChange={(event) => onChange(event.currentTarget.value)} />
  ),
}));

async function act(callback: () => void | Promise<void>) {
  let result: void | Promise<void> = undefined;
  flushSync(() => {
    result = callback();
  });
  await result;
}

async function flushReact() {
  await act(async () => {
    for (let i = 0; i < 4; i += 1) {
      await Promise.resolve();
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    }
  });
}

function makeAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: "agent-1",
    companyId: "company-1",
    name: "Claudia",
    role: "Engineer",
    title: null,
    icon: null,
    status: "idle",
    reportsTo: null,
    capabilities: null,
    adapterType: "claude_local",
    adapterConfig: {},
    runtimeConfig: {},
    defaultEnvironmentId: null,
    contextMode: "thin",
    budgetMonthlyCents: 0,
    spentMonthlyCents: 0,
    permissions: {},
    lastHeartbeatAt: null,
    metadata: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  } as Agent;
}

const binding = { mode: "responsible_user", provider: "anthropic", method: "subscription" } as const;
const signedIn: HostAiLoginStatus = {
  adapterType: "claude_local", signedIn: true, method: "subscription", account: "Test account", plan: "Max", error: null,
  signIn: { state: "idle", url: null, acceptsCode: false, error: null },
};

describe("AgentConfigForm on a PC whose Claude Code sign-in agents use", () => {
  const roots: Root[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    mockEnvironmentsApi.list.mockResolvedValue([]);
    mockEnvironmentsApi.capabilities.mockResolvedValue({ adapters: {}, sandboxProviders: {} });
    mockInstanceSettingsApi.get.mockResolvedValue({});
    mockInstanceSettingsApi.getExperimental.mockResolvedValue({});
    mockInstanceSettingsApi.getGeneral.mockResolvedValue({ censorUsernameInLogs: false, defaultEnvironmentId: null });
    mockSecretsApi.list.mockResolvedValue([]);
    mockSecretsApi.listProposals.mockResolvedValue([]);
    mockAgentsApi.list.mockResolvedValue([]);
    mockAgentsApi.detectModel.mockResolvedValue({ model: null, candidates: [] });
    mockAgentsApi.adapterModels.mockResolvedValue([]);
    mockAgentsApi.getHostAiLogin.mockResolvedValue(signedIn);
    vi.spyOn(aiConnectionsApi, "list").mockResolvedValue({ currentUserId: "user-1", canManageConnections: true, pools: [], pluginProviders: [], connections: [] });
  });

  afterEach(() => {
    while (roots.length > 0) flushSync(() => roots.pop()!.unmount());
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function render(agent: Agent, onSave = vi.fn().mockResolvedValue(undefined)) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryDefaults(queryKeys.health, { staleTime: Infinity });
    client.setQueryData(queryKeys.health, { status: "ok", hostAiLoginSupported: true });
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <TooltipProvider><ToastProvider><AgentConfigForm mode="edit" agent={agent} onSave={onSave} /></ToastProvider></TooltipProvider>
        </QueryClientProvider>,
      );
    });
    await flushReact();
    return { container, onSave };
  }

  it("shows this PC's sign-in, not the legacy notice, for an agent without a connection", async () => {
    const { container } = await render(makeAgent());
    expect(container.textContent).not.toContain("Choose a managed connection");
    expect(container.querySelector('[role="combobox"][aria-label="Connection"]')?.textContent).toBe("This PC’s sign-in");
    expect(container.textContent).toContain("Test account");
  });

  const remote = { id: "env-ssh", companyId: "company-1", name: "Server", driver: "ssh", status: "active", config: {}, metadata: {} };

  it.each([
    ["runs on Paperclip Runner", { adapterType: "paperclip_runner", adapterConfig: { provider: "claude" } }],
    ["runs in a remote environment", { defaultEnvironmentId: "env-ssh" }],
    ["brings its own API key", { adapterConfig: { env: { ANTHROPIC_API_KEY: { type: "plain", value: "key" } } } }],
  ] as Array<[string, Partial<Agent>]>)("does not claim or offer this PC's sign-in for an agent that %s", async (_label, overrides) => {
    mockEnvironmentsApi.list.mockResolvedValue([remote]);
    const { container } = await render(makeAgent(overrides));
    await vi.waitFor(() => expect(container.textContent).toContain("Existing authentication"));
    expect(container.textContent).not.toContain("This PC’s sign-in");
    expect(container.textContent).not.toContain("Your agents use the same account");
  });

  it("does not offer it when the instance's default environment is remote", async () => {
    mockInstanceSettingsApi.get.mockResolvedValue({ defaultEnvironmentId: "env-ssh" });
    mockEnvironmentsApi.list.mockResolvedValue([remote]);
    const { container } = await render(makeAgent());
    await vi.waitFor(() => expect(container.textContent).toContain("Existing authentication"));
    expect(container.textContent).not.toContain("This PC’s sign-in");
  });

  it("saves an explicit clear when an agent moves from its connection to this PC's sign-in", async () => {
    const { container, onSave } = await render(makeAgent({ runtimeConfig: { aiConnection: binding, heartbeat: { enabled: true } } }));
    const trigger = container.querySelector<HTMLElement>('[role="combobox"][aria-label="Connection"]')!;
    await act(async () => {
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    await flushReact();
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((el) => el.textContent === "This PC’s sign-in")!;
    await act(async () => {
      option.click();
    });
    await flushReact();
    expect(container.textContent).toContain("Test account");

    const save = [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save")!;
    await act(async () => {
      save.click();
    });
    await flushReact();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0]![0].runtimeConfig).toEqual({ aiConnection: null, heartbeat: { enabled: true } });
  });

  it("tests this PC's sign-in, not the saved connection, once it is chosen but not saved", async () => {
    mockAgentsApi.testEnvironment.mockResolvedValue({ adapterType: "claude_local", status: "pass", checks: [], testedAt: new Date(0).toISOString() });
    const { container } = await render(makeAgent({ runtimeConfig: { aiConnection: binding } }));
    const trigger = container.querySelector<HTMLElement>('[role="combobox"][aria-label="Connection"]')!;
    await act(async () => {
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    await flushReact();
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((el) => el.textContent === "This PC’s sign-in")!;
    await act(async () => {
      option.click();
    });
    await flushReact();

    const test = [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Test")!;
    await act(async () => {
      test.click();
    });
    await vi.waitFor(() => expect(mockAgentsApi.testEnvironment).toHaveBeenCalled());
    const body = mockAgentsApi.testEnvironment.mock.calls[0]![2] as Record<string, unknown>;
    expect(Object.hasOwn(body, "aiConnection")).toBe(true);
    expect(body.aiConnection).toBeNull();
  });
});
