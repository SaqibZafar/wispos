// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HostAiLoginStatus } from "@paperclipai/shared";
import { agentsApi } from "@/api/agents";
import { queryKeys } from "@/lib/queryKeys";
import { AgentLifecycleStatus } from "./AgentLifecycleStatus";

vi.mock("@/api/agents", () => ({ agentsApi: { getHostAiLogin: vi.fn(), startHostAiLogin: vi.fn() } }));

/** React Query tells its observers on a later tick. */
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

const status = (signedIn: boolean | null, type: "claude_local" | "codex_local" = "claude_local"): HostAiLoginStatus => ({
  adapterType: type, signedIn, method: signedIn ? "subscription" : null, account: null, plan: null,
  error: signedIn === null ? "Codex on this PC keeps its sign-in in the Windows credential store, where agents cannot use it." : null,
  signIn: { state: "idle", url: null, acceptsCode: false, error: null },
});
const waiting = {
  companyId: "company-1", adapterType: "claude_local", adapterConfig: {}, runtimeConfig: {}, defaultEnvironmentId: null,
  lifecycleState: "verifying", lifecycleError: "Claude Code is not signed in.",
} as const;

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
  client.setQueryData(queryKeys.health, { status: "ok", hostAiLoginSupported: true });
  client.setQueryData(queryKeys.instance.settings, { defaultEnvironmentId: null });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  client.clear();
  vi.clearAllMocks();
});

async function render(agent: object) {
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      <AgentLifecycleStatus agent={agent as never} onRetry={vi.fn()} retryPending={false} />
    </QueryClientProvider>,
  ));
  await settle();
  await settle();
}

const signInButton = () => [...container.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Sign in to"));

it("offers this PC's sign-in beside Retry now while the agent waits for it", async () => {
  vi.mocked(agentsApi.getHostAiLogin).mockResolvedValue(status(false));
  await render(waiting);
  expect(container.textContent).toContain("Retry now");
  expect(signInButton()?.textContent).toBe("Sign in to Claude");

  await act(async () => signInButton()!.click());
  await settle();
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("Claude on this PC");
  expect(dialog.textContent).toContain("isn’t signed in on this PC yet");
});

it("explains a Codex sign-in agents cannot reach in the same dialog", async () => {
  vi.mocked(agentsApi.getHostAiLogin).mockResolvedValue(status(null, "codex_local"));
  await render({ ...waiting, adapterType: "codex_local" });
  await act(async () => signInButton()!.click());
  await settle();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Windows credential store");
});

it("does not offer a sign-in when the PC is signed in or the agent has its own connection", async () => {
  vi.mocked(agentsApi.getHostAiLogin).mockResolvedValue(status(true));
  await render(waiting);
  expect(container.textContent).toContain("Retry now");
  expect(signInButton()).toBeUndefined();

  await render({ ...waiting, runtimeConfig: { aiConnection: { provider: "anthropic", method: "subscription", mode: "responsible_user" } } });
  expect(signInButton()).toBeUndefined();
});
