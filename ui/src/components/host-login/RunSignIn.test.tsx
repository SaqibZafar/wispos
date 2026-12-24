// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HostAiLoginStatus } from "@paperclipai/shared";
import { agentsApi } from "@/api/agents";
import { queryKeys } from "@/lib/queryKeys";
import { RunSignIn } from "./RunSignIn";

vi.mock("@/api/agents", () => ({ agentsApi: { list: vi.fn(), getHostAiLogin: vi.fn() } }));

/** React Query tells its observers on a later tick. */
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

const signedIn = (type: "claude_local" | "codex_local"): HostAiLoginStatus => ({
  adapterType: type, signedIn: true, method: "subscription", account: null, plan: null, error: null,
  signIn: { state: "idle", url: null, acceptsCode: false, error: null },
});
const agent = { id: "agent-1", adapterType: "claude_local", adapterConfig: {}, runtimeConfig: {}, defaultEnvironmentId: null };

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;
beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryDefaults(queryKeys.health, { staleTime: Infinity });
  client.setQueryDefaults(queryKeys.instance.settings, { staleTime: Infinity });
  client.setQueryData(queryKeys.instance.settings, { defaultEnvironmentId: null });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  client.clear();
  vi.clearAllMocks();
});

async function render(agents: object[], hostAiLoginSupported = true) {
  client.setQueryData(queryKeys.health, { status: "ok", hostAiLoginSupported });
  vi.mocked(agentsApi.list).mockResolvedValue(agents as never);
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      <RunSignIn companyId="company-1" agentId="agent-1"><p>The provider's own way</p></RunSignIn>
    </QueryClientProvider>,
  ));
  await settle();
  await settle();
}

const button = () => container.querySelector("button");

it.each([["claude_local", "Claude"], ["codex_local", "Codex"]] as const)("renews the %s sign-in of this PC where the run failed", async (adapterType, tool) => {
  vi.mocked(agentsApi.getHostAiLogin).mockResolvedValue(signedIn(adapterType));
  await render([{ ...agent, adapterType }]);
  expect(container.textContent).not.toContain("The provider's own way");
  expect(button()?.textContent).toBe(`Sign in to ${tool}`);

  await act(async () => button()!.click());
  await settle();
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain(`${tool} on this PC`);
});

it("leaves other agents their own way", async () => {
  await render([{ ...agent, runtimeConfig: { aiConnection: { provider: "anthropic", method: "subscription", mode: "responsible_user" } } }]);
  expect(container.textContent).toBe("The provider's own way");

  await render([{ ...agent, id: "someone-else" }]);
  expect(container.textContent).toBe("The provider's own way");
});

it("leaves servers without a PC sign-in as they were", async () => {
  await render([agent], false);
  expect(container.textContent).toBe("The provider's own way");
});
