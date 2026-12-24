// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectionIntentInteraction } from "@paperclipai/shared";
import { ConnectionIntentInteractionBody } from "./ConnectionIntentInteractionBody";
import { agentsApi } from "@/api/agents";
import { queryKeys } from "@/lib/queryKeys";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  setupOptions: vi.fn(),
  decline: vi.fn(),
  setupFlowProps: vi.fn(),
}));

vi.mock("@/api/connection-intents", () => ({
  connectionIntentsApi: {
    setupOptions: mocks.setupOptions,
    complete: vi.fn(),
    decline: mocks.decline,
    setPhase: vi.fn(),
  },
}));

vi.mock("@/api/agents", () => ({
  agentsApi: {
    adoptAiConnection: vi.fn(),
    get: vi.fn(),
    update: vi.fn(),
  },
}));

vi.mock("@/api/ai-connections", () => ({
  aiConnectionsApi: {
    setDefault: vi.fn(),
  },
}));

vi.mock("@/lib/router", () => ({
  useNavigate: () => vi.fn(),
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));

vi.mock("./ConnectionSetupFlow", () => ({
  ConnectionSetupFlow: (props: Record<string, unknown>) => {
    mocks.setupFlowProps(props);
    return <div data-testid="setup-flow" />;
  },
}));

vi.mock("@/components/ai-connections/AiConnectionCredentialStep", () => ({
  AiConnectionCredentialStep: ({ onUseHostLogin, hostLoginNote }: { onUseHostLogin?: () => void; hostLoginNote?: ReactNode }) => <>
    <button type="button" disabled={!onUseHostLogin} onClick={onUseHostLogin}>Keep PC sign-in</button>
    {!onUseHostLogin && <p>{hostLoginNote}</p>}
  </>,
}));

function buildInteraction(): ConnectionIntentInteraction {
  return {
    id: "intent-1",
    companyId: "company-1",
    issueId: "issue-1",
    kind: "connection_intent",
    status: "pending",
    title: "Connect GitHub",
    summary: null,
    continuationPolicy: "wake_assignee",
    requestedResolverPolicy: "human_only",
    effectiveResolverPolicy: "human_only",
    resolverPolicy: "human_only",
    legacyResolverPolicyAliases: { requested: null, effective: null },
    resolverPolicyProvenance: "explicit",
    effectiveResolverPolicySource: "requested",
    addresseeAgentId: null,
    addresseeUserId: "user-1",
    createdByAgentId: "agent-1",
    createdByUserId: null,
    sourceRunId: "run-1",
    sourceCommentId: null,
    resolvedByAgentId: null,
    resolvedByUserId: null,
    resolvedAt: null,
    dismissedAt: null,
    dismissedByUserId: null,
    payload: {
      version: 1,
      serviceSlug: "github",
      serviceName: "GitHub",
      requestingAgentId: "agent-1",
      requestingAgentName: "Agent One",
      phase: "requested",
    },
    result: null,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z"),
  };
}

describe("ConnectionIntentInteractionBody setup-options caching", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("reuses fresh setup-options across remounts without refetching and invalidates on decline", async () => {
    const interaction = buildInteraction();
    mocks.setupOptions.mockResolvedValue({
      version: 1,
      interaction,
      service: {
        service: "github",
        name: "GitHub",
        description: null,
        logoUrl: null,
        methods: [],
        source: "catalog",
        state: "available",
        connectionId: null,
      },
      existingConnections: [],
      requestedAgentId: "agent-1",
    });
    mocks.decline.mockResolvedValue({
      ...interaction,
      status: "rejected",
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ConnectionIntentInteractionBody interaction={interaction} currentUserId="user-1" addresseeLabel="User One" />
        </QueryClientProvider>,
      );
    });
    await vi.waitFor(() => expect(mocks.setupOptions).toHaveBeenCalledTimes(1));

    // Unmount and remount within staleTime -> should reuse cache without refetching.
    await act(async () => {
      root.render(<QueryClientProvider client={queryClient}><div /></QueryClientProvider>);
    });
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ConnectionIntentInteractionBody interaction={interaction} currentUserId="user-1" addresseeLabel="User One" />
        </QueryClientProvider>,
      );
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    expect(mocks.setupOptions).toHaveBeenCalledTimes(1);

    // Declining must invalidate the setup-options query key.
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const declineButton = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Not now"),
    );
    expect(declineButton).toBeTruthy();
    await act(async () => {
      declineButton!.click();
    });
    await vi.waitFor(() => expect(mocks.decline).toHaveBeenCalledTimes(1));
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["connection-intent", interaction.id, "setup-options"],
    });
  });

  it("locks setup to the requesting agent and forces a new connection when requestedAgentLowTrust is true", async () => {
    const interaction: ConnectionIntentInteraction = {
      ...buildInteraction(),
      id: "intent-low-trust",
      title: "Connect Plain",
      payload: {
        version: 1,
        serviceSlug: "plain",
        serviceName: "Plain",
        requestingAgentId: "agent-low-trust",
        requestingAgentName: "Plain Support",
        phase: "requested",
      },
    };
    mocks.setupOptions.mockResolvedValue({
      version: 1,
      interaction,
      service: {
        service: "plain",
        name: "Plain",
        description: null,
        logoUrl: null,
        methods: [],
        source: "catalog",
        state: "available",
        connectionId: null,
      },
      existingConnections: [],
      requestedAgentId: "agent-low-trust",
      requestedAgentLowTrust: true,
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ConnectionIntentInteractionBody
            interaction={interaction}
            currentUserId="user-1"
            addresseeLabel="User One"
            renderSetup={(props) => {
              mocks.setupFlowProps(props);
              return <div data-testid="setup-flow" />;
            }}
          />
        </QueryClientProvider>,
      );
    });
    await vi.waitFor(() => {
      expect(mocks.setupOptions).toHaveBeenCalledTimes(1);
      expect(container.textContent).toContain("Low-trust agents can’t use company-wide connections");
    });

    const connectButton = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.trim() === "Connect",
    );
    expect(connectButton).toBeTruthy();
    await act(async () => {
      connectButton!.click();
    });
    await vi.waitFor(() => expect(mocks.setupFlowProps).toHaveBeenCalled());
    const lastProps = mocks.setupFlowProps.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(lastProps).toMatchObject({
      requestedAgentId: "agent-low-trust",
      requiredAgentId: undefined,
      forceNewConnection: true,
    });
  });
});

describe("ConnectionIntentInteractionBody on a PC with Claude Code signed in", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  async function renderAiRequest(runtimeConfig: Record<string, unknown>) {
    const base = buildInteraction();
    const interaction: ConnectionIntentInteraction = {
      ...base,
      payload: { ...base.payload, serviceSlug: "anthropic", serviceName: "Claude", purpose: "ai" },
    };
    mocks.setupOptions.mockResolvedValue({
      version: 1, interaction, existingConnections: [], requestedAgentId: "agent-1",
      aiConnection: { provider: "anthropic", method: "subscription", mode: "responsible_user" },
      service: { service: "anthropic", name: "Claude", description: null, logoUrl: null, methods: [], source: "catalog", state: "available", connectionId: null },
    });
    vi.mocked(agentsApi.get).mockResolvedValue({ id: "agent-1", companyId: "company-1", adapterType: "claude_local", adapterConfig: {}, runtimeConfig } as never);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(queryKeys.health, { status: "ok", hostAiLoginSupported: true });
    queryClient.setQueryData(queryKeys.instance.settings, { defaultEnvironmentId: null });
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ConnectionIntentInteractionBody interaction={interaction} currentUserId="user-1" addresseeLabel="User One" />
        </QueryClientProvider>,
      );
    });
    await vi.waitFor(() => expect(agentsApi.get).toHaveBeenCalled());
    const open = await vi.waitFor(() => {
      const button = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Connect Claude"));
      expect(button).toBeTruthy();
      return button!;
    });
    await act(async () => open.click());
    return [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Keep PC sign-in")!;
  }

  it("resolves the request when an agent without a connection keeps this PC's sign-in", async () => {
    mocks.decline.mockResolvedValue({ ...buildInteraction(), status: "rejected" });
    const keep = await renderAiRequest({});
    await vi.waitFor(() => expect(keep.disabled).toBe(false));
    await act(async () => keep.click());
    await vi.waitFor(() => expect(mocks.decline).toHaveBeenCalledWith("intent-1", "Agent One uses the Claude sign-in on this PC. Retry the task to continue."));
  });

  it("keeps waiting for an account when the agent has its own connection", async () => {
    const keep = await renderAiRequest({ aiConnection: { provider: "anthropic", method: "subscription", mode: "responsible_user" } });
    expect(keep.disabled).toBe(true);
    await vi.waitFor(() => expect(container.textContent).toContain("Use an API key, or choose “This PC’s sign-in” in Agent One’s settings."));
    expect(container.querySelector('a[href*="/agents/"]')?.textContent).toBe("Agent One’s settings");
  });

  it("says why a request closed when the agent uses this PC's sign-in", async () => {
    const base = buildInteraction();
    const reason = "Agent One uses the Claude sign-in on this PC. Retry the task to continue.";
    const interaction = { ...base, status: "rejected", payload: { ...base.payload, serviceSlug: "anthropic", serviceName: "Claude", purpose: "ai" },
      result: { version: 1, outcome: "declined", reason } } as ConnectionIntentInteraction;
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <ConnectionIntentInteractionBody interaction={interaction} currentUserId="user-1" addresseeLabel="User One" />
        </QueryClientProvider>,
      );
    });
    expect(container.textContent).toContain(reason);
    expect(container.textContent).not.toContain("still needs a working AI connection");
  });
});
