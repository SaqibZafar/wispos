// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppsConnect } from "./AppsConnect";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  searchParams: new URLSearchParams("aiLogin=login-1"),
  loginSetup: vi.fn(),
}));

vi.mock("@/lib/router", () => ({
  Link: () => null,
  useNavigate: () => mocks.navigate,
  useParams: () => ({}),
  useSearchParams: () => [mocks.searchParams, vi.fn()] as const,
}));
vi.mock("@/context/CompanyContext", () => ({ useCompany: () => ({ selectedCompanyId: "company-1" }) }));
vi.mock("@/hooks/useConnectorAvailability", () => ({ useConnectorAvailability: () => ({ loaded: true, failed: false, enabled: () => true }) }));
vi.mock("@/api/ai-connections", () => ({ aiConnectionsApi: { loginSetup: mocks.loginSetup, list: vi.fn() } }));
vi.mock("@/features/connections/ConnectionSetupFlow", () => ({ ConnectionSetupFlow: () => null }));
vi.mock("@/components/ai-connections/AiConnectionPoolConnector", () => ({ AiConnectionPoolConnector: () => null }));
vi.mock("@/components/ai-connections/AiProviderSetup", () => ({ AiProviderSetup: () => null }));
vi.mock("@/components/ai-connections/AiConnectionCredentialStep", () => ({
  AiConnectionCredentialStep: ({ onUseHostLogin }: { onUseHostLogin?: () => void }) => (
    <button type="button" disabled={!onUseHostLogin} onClick={onUseHostLogin}>Keep PC sign-in</button>
  ),
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  mocks.loginSetup.mockResolvedValue({ intent: { provider: "anthropic", method: "subscription", name: "My Claude", ownership: "personal" }, environmentId: null });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

it("leaves a resumed Claude sign-in for the Apps page when the person keeps this PC's sign-in", async () => {
  await act(async () => root.render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><AppsConnect /></QueryClientProvider>,
  ));
  const keep = await vi.waitFor(() => {
    const button = [...host.querySelectorAll("button")].find((b) => b.textContent === "Keep PC sign-in");
    expect(button?.disabled).toBe(false);
    return button!;
  });
  await act(async () => keep.click());
  expect(mocks.navigate).toHaveBeenCalledWith("/apps");
  expect(mocks.navigate).toHaveBeenCalledTimes(1);
});
