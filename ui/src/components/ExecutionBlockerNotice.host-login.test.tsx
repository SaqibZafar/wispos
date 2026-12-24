// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HostAiLoginStatus, TaskInterruptionPresentation } from "@paperclipai/shared";
import { agentsApi } from "@/api/agents";
import { queryKeys } from "@/lib/queryKeys";
import { ExecutionBlockerNotice } from "./ExecutionBlockerNotice";

vi.mock("@/lib/router", async () => ({ Link: (await import("react-router-dom")).Link }));
vi.mock("@/api/agents", () => ({ agentsApi: { getHostAiLogin: vi.fn(() => new Promise(() => {})), startHostAiLogin: vi.fn() } }));

/** React Query tells its observers on a later tick. */
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

const presentation: TaskInterruptionPresentation = {
  intentId: null, responsibility: "user", state: "waiting_for_user", userAction: "reconnect", canRetry: true,
  nextRetryAt: null, sourceRunIds: ["run-1"], observedRunId: "run-1",
};
const unmanaged = { adapterType: "claude_local", adapterConfig: {}, runtimeConfig: {} };
const status = (signIn: Partial<HostAiLoginStatus["signIn"]> = {}): HostAiLoginStatus => ({
  adapterType: "claude_local", signedIn: true, method: "subscription", account: "Test account", plan: "Max", error: null,
  signIn: { state: "idle", url: null, acceptsCode: false, error: null, ...signIn },
});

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

async function render(agent: object, supported: boolean, onRetry = vi.fn()) {
  client.setQueryData(queryKeys.health, { status: "ok", hostAiLoginSupported: supported });
  client.setQueryData(queryKeys.instance.settings, { defaultEnvironmentId: null });
  client.setQueryData(queryKeys.environments.list("company-1"), [{ id: "env-ssh", driver: "ssh" }]);
  client.setQueryData(queryKeys.agents.hostLogin("company-1", "claude_local"), status());
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ExecutionBlockerNotice presentation={presentation} canRetry onRetry={onRetry} companyId="company-1" agent={agent as never} />
      </MemoryRouter>
    </QueryClientProvider>,
  ));
  return onRetry;
}

it("renews the Claude sign-in on this PC in place and retries the task once it succeeds", async () => {
  vi.mocked(agentsApi.startHostAiLogin).mockResolvedValue(status({ state: "running", url: "https://example.test/sign-in" }));
  const onRetry = await render(unmanaged, true);
  expect(container.textContent).toContain("The Claude sign-in on this PC needs renewing. Sign in again and the task retries.");
  expect(container.querySelector('a[href="/apps"]')).toBeNull();

  await act(async () => [...container.querySelectorAll("button")].find((b) => b.textContent === "Sign in")!.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("the provider turned the last request away");
  expect([...dialog.querySelectorAll("button")].some((b) => b.textContent?.includes("Sign in again"))).toBe(true);

  await act(async () => [...dialog.querySelectorAll("button")].find((b) => b.textContent?.includes("Sign in again"))!.click());
  await settle();
  expect(agentsApi.startHostAiLogin).toHaveBeenCalledWith("company-1", "claude_local");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Finish signing in in your browser");
  expect(onRetry).not.toHaveBeenCalled();
  await act(async () => client.setQueryData(queryKeys.agents.hostLogin("company-1", "claude_local"), status({ state: "succeeded" })));
  await settle();
  expect(onRetry).toHaveBeenCalledTimes(1);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("offers the Codex sign-in on this PC for a run that failed with codex_auth_required", async () => {
  const signedOut: HostAiLoginStatus = { ...status(), adapterType: "codex_local", signedIn: false, method: null, account: null, plan: null };
  client.setQueryData(queryKeys.agents.hostLogin("company-1", "codex_local"), signedOut);
  await render({ ...unmanaged, adapterType: "codex_local" }, true);
  client.setQueryData(queryKeys.agents.hostLogin("company-1", "codex_local"), signedOut);
  expect(container.textContent).toContain("The Codex sign-in on this PC");
  expect(container.querySelector('a[href="/apps"]')).toBeNull();
  await act(async () => [...container.querySelectorAll("button")].find((b) => b.textContent === "Sign in")!.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("Codex on this PC");
  expect(dialog.textContent).toContain("Codex isn’t signed in on this PC yet");
});

it("keeps today's guidance for an agent with its own connection or a machine without PC sign-in", async () => {
  await render({ ...unmanaged, runtimeConfig: { aiConnection: { provider: "anthropic", method: "subscription", mode: "responsible_user" } } }, true);
  expect(container.textContent).toContain("Sign in or connect an AI account for this agent, then retry.");
  expect(container.querySelector('a[href="/apps"]')).not.toBeNull();

  await render(unmanaged, false);
  expect(container.textContent).toContain("Sign in or connect an AI account for this agent, then retry.");
  expect(container.querySelector('a[href="/apps"]')).not.toBeNull();
});

it.each([
  ["on Paperclip Runner", { adapterType: "paperclip_runner", adapterConfig: { provider: "claude" } }],
  ["in a remote environment", { defaultEnvironmentId: "env-ssh" }],
  ["with its own API key", { adapterConfig: { env: { ANTHROPIC_API_KEY: { type: "secret_ref", secretId: "secret-1" } } } }],
])("does not blame this PC's sign-in for an agent %s", async (_label, overrides) => {
  await render({ ...unmanaged, ...overrides }, true);
  expect(container.textContent).not.toContain("sign-in on this PC");
  expect(container.querySelector('a[href="/apps"]')).not.toBeNull();
});
