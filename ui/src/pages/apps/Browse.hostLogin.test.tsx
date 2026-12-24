// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HostAiLoginStatus } from "@paperclipai/shared";
import { queryKeys } from "@/lib/queryKeys";
import { ConnectorCard, type ConnectorRowModel } from "./Browse";

vi.mock("@/context/CompanyContext", () => ({ useCompany: () => ({ selectedCompanyId: "company-1" }) }));
vi.mock("@/api/agents", () => ({ agentsApi: { getHostAiLogin: vi.fn(() => new Promise(() => {})) } }));
vi.mock("./AppLogo", () => ({ AppLogo: () => null }));

const row = (slug: string, name: string) => ({
  key: slug, slug, name, description: "", brandKey: slug, entry: null,
  applications: [], connections: [], chatEndpoints: [],
}) as unknown as ConnectorRowModel;
const signedIn: HostAiLoginStatus = {
  adapterType: "claude_local", signedIn: true, method: "subscription", account: "Test account", plan: "Max", error: null,
  signIn: { state: "idle", url: null, acceptsCode: false, error: null },
};

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;
beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  client.clear();
});

async function render(card: ConnectorRowModel, supported: boolean) {
  client.setQueryData(queryKeys.health, { status: "ok", hostAiLoginSupported: supported });
  client.setQueryData(queryKeys.agents.hostLogin("company-1", "claude_local"), signedIn);
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      <ConnectorCard row={card} userProfileById={new Map()} onNavigate={vi.fn()} onRequestRemove={vi.fn()} chatConnectorsEnabled={false} />
    </QueryClientProvider>,
  ));
}

it("lists the Claude sign-in on this PC with its account and plan, and opens the shared card", async () => {
  await render(row("anthropic", "Claude"), true);
  expect(container.textContent).toContain("Test account");
  expect(container.textContent).toContain("Max plan");
  expect(container.textContent).toContain("On this PC");

  await act(async () => [...container.querySelectorAll("button")].find((b) => b.textContent === "Change account")!.click());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Claude on this PC");
});

it("adds nothing where the PC sign-in is not supported or the app is not Claude or Codex", async () => {
  await render(row("anthropic", "Claude"), false);
  expect(container.textContent).not.toContain("On this PC");
  await render(row("openrouter", "OpenRouter"), true);
  expect(container.textContent).not.toContain("On this PC");
});
