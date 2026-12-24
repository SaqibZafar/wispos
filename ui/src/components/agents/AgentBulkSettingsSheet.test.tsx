// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Agent } from "@paperclipai/shared";
import { AgentBulkSettingsSheet } from "./AgentBulkSettingsSheet";
import { queryKeys } from "@/lib/queryKeys";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const { binding, list, adapterModels, updateRuntimeSettings } = vi.hoisted(() => ({
  binding: {
    provider: "openai", method: "api_key", mode: "shared",
    connectionId: "10000000-0000-4000-8000-000000000001",
    grantId: "10000000-0000-4000-8000-000000000002",
  },
  list: vi.fn(),
  adapterModels: vi.fn(),
  updateRuntimeSettings: vi.fn(),
}));

vi.mock("@/api/ai-connections", () => ({ aiConnectionsApi: { list } }));
vi.mock("@/api/agents", () => ({ agentsApi: { adapterModels, updateRuntimeSettings } }));
vi.mock("@/components/ai-connections/AiConnectionField", () => ({
  aiProviderForAdapter: () => "openai",
  AiConnectionField: ({ onChange, onUseHostLogin }: { onChange: (value: unknown) => void; onUseHostLogin?: () => void }) => <>
    <button type="button" onClick={() => onChange(binding)}>Pick connection</button>
    {onUseHostLogin && <button type="button" onClick={onUseHostLogin}>Pick this PC</button>}
  </>,
}));

vi.mock("@/components/AgentConfigForm", () => ({
  ModelDropdown: ({ onChange }: { onChange: (value: string) => void }) => (
    <button type="button" onClick={() => onChange("paperclip/gpt-5.5")}>Pick model</button>
  ),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  adapterModels.mockResolvedValue([]);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

async function pickConnection(routing: unknown, model: string) {
  list.mockResolvedValue({
    currentUserId: "user-1", canManageConnections: true, pools: [],
    connections: [{
      id: binding.connectionId, grantId: binding.grantId, companyId: "company-1", name: "Team key",
      provider: "openai", method: "api_key", ownership: "shared", status: "connected", isDefault: false, routing,
    }],
  });
  const agent = { id: "agent-1", name: "Pixel", companyId: "company-1", adapterType: "pi_local", adapterConfig: { model }, runtimeConfig: {}, status: "idle" } as unknown as Agent;
  await act(async () => root.render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AgentBulkSettingsSheet companyId="company-1" agents={[agent]} totalSelected={1} onClose={() => {}} />
    </QueryClientProvider>,
  ));
  await act(async () => document.querySelector<HTMLElement>('[aria-label="Change connection"]')!.click());
  await act(async () => [...document.querySelectorAll("button")].find(b => b.textContent === "Pick connection")!.click());
  await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}

it("explains a blocked update when the connection field reports no problem", async () => {
  await pickConnection({ kind: "microsoft-foundry", models: [{ id: "gpt-5.5" }] }, "paperclip/other");
  await act(async () => document.querySelector<HTMLElement>('[aria-label="Change default model"]')!.click());
  await act(async () => [...document.querySelectorAll("button")].find(b => b.textContent === "Pick model")!.click());
  const update = [...document.querySelectorAll("button")].find(b => b.textContent === "Update 1 agent")!;
  expect(update.disabled).toBe(true);
  expect([...document.querySelectorAll('[role="alert"]')].map(a => a.textContent)).toEqual(["Choose a model compatible with this connection."]);
});

it("leaves an incompatible connection to the connection field", async () => {
  await pickConnection({ kind: "bedrock", models: [] }, "openai/astra-6.2");
  expect(document.querySelectorAll('[role="alert"]')).toHaveLength(0);
});

it("moves agents onto this PC's sign-in by clearing their connection", async () => {
  list.mockResolvedValue({
    currentUserId: "user-1", canManageConnections: true, pools: [],
    connections: [{
      id: binding.connectionId, grantId: binding.grantId, companyId: "company-1", name: "Team key",
      provider: "openai", method: "api_key", ownership: "shared", status: "connected", isDefault: false,
    }],
  });
  const agent = { id: "agent-1", name: "Pixel", companyId: "company-1", adapterType: "codex_local", adapterConfig: { model: "gpt-5.5" },
    runtimeConfig: { aiConnection: binding }, status: "idle" } as unknown as Agent;
  updateRuntimeSettings.mockResolvedValue({ ...agent, runtimeConfig: {} });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(queryKeys.health, { status: "ok", hostAiLoginSupported: true });
  client.setQueryData(queryKeys.instance.settings, { defaultEnvironmentId: null });
  const onClose = vi.fn();
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      <AgentBulkSettingsSheet companyId="company-1" agents={[agent]} totalSelected={1} onClose={onClose} />
    </QueryClientProvider>,
  ));
  await act(async () => document.querySelector<HTMLElement>('[aria-label="Change connection"]')!.click());
  await act(async () => [...document.querySelectorAll("button")].find(b => b.textContent === "Pick connection")!.click());
  await act(async () => [...document.querySelectorAll("button")].find(b => b.textContent === "Pick this PC")!.click());
  const update = await vi.waitFor(() => {
    const button = [...document.querySelectorAll("button")].find(b => b.textContent === "Update 1 agent")!;
    expect(button.disabled).toBe(false);
    return button;
  });
  expect(document.querySelector('[aria-label="Changes to apply"]')?.textContent).toContain("Team key");
  expect(document.querySelector('[aria-label="Changes to apply"]')?.textContent).toContain("This PC’s sign-in");
  await act(async () => update.click());
  expect(updateRuntimeSettings).toHaveBeenCalledWith("agent-1", {
    harness: "codex_local", aiConnection: null, expected: { model: "gpt-5.5", aiConnection: binding },
  }, "company-1");
  expect(onClose).toHaveBeenCalledWith(["agent-1"], true);
});

it.each([
  ["Paperclip Runner", { adapterType: "paperclip_runner", adapterConfig: { provider: "codex", model: "gpt-5.5" } }],
  ["a remote environment", { defaultEnvironmentId: "env-ssh" }],
])("does not offer this PC's sign-in when one of the agents uses %s", async (_label, overrides) => {
  list.mockResolvedValue({ currentUserId: "user-1", canManageConnections: true, pools: [], connections: [] });
  const agent = { id: "agent-1", name: "Pixel", companyId: "company-1", adapterType: "codex_local", adapterConfig: { model: "gpt-5.5" },
    runtimeConfig: { aiConnection: binding }, status: "idle" } as unknown as Agent;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(queryKeys.health, { status: "ok", hostAiLoginSupported: true });
  client.setQueryData(queryKeys.instance.settings, { defaultEnvironmentId: null });
  client.setQueryData(queryKeys.environments.list("company-1"), [{ id: "env-ssh", driver: "ssh" }]);
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      <AgentBulkSettingsSheet companyId="company-1" agents={[agent, { ...agent, id: "agent-2", ...overrides } as Agent]} totalSelected={2} onClose={() => {}} />
    </QueryClientProvider>,
  ));
  await act(async () => document.querySelector<HTMLElement>('[aria-label="Change connection"]')!.click());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect([...document.querySelectorAll("button")].some(b => b.textContent === "Pick this PC")).toBe(false);
  expect(document.querySelector('[aria-label="Changes to apply"]')).toBeNull();
});
