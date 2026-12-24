// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, focusManager } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { HostAiLoginStatus } from "@paperclipai/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryKeys } from "@/lib/queryKeys";
import { useHostAiLogin, type HostAiLogin } from "./useHostAiLogin";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  getHostAiLogin: vi.fn(),
  startHostAiLogin: vi.fn(),
  submitHostAiLoginCode: vi.fn(),
  cancelHostAiLogin: vi.fn(),
}));

vi.mock("@/api/agents", () => ({ agentsApi: mocks }));
vi.mock("@/api/health", () => ({ healthApi: { get: vi.fn() } }));

function status(overrides: Omit<Partial<HostAiLoginStatus>, "signIn"> & { signIn?: Partial<HostAiLoginStatus["signIn"]> } = {}): HostAiLoginStatus {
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
let current: HostAiLogin;

function Probe({ adapterType }: { adapterType: string }) {
  current = useHostAiLogin("company-1", adapterType, true);
  return null;
}

function render(adapterType = "claude_local") {
  flushSync(() => root.render(<QueryClientProvider client={client}><Probe adapterType={adapterType} /></QueryClientProvider>));
}

beforeEach(() => {
  vi.clearAllMocks();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
  focusManager.setFocused(undefined);
});

describe("useHostAiLogin", () => {
  it("reports a finished sign-in only when this hook started it", async () => {
    mocks.getHostAiLogin.mockResolvedValue(status({ signIn: { state: "succeeded" } }));
    render();
    await vi.waitFor(() => expect(current.signedIn).toBe(true));
    expect(current.signedInHere).toBe(false);

    mocks.startHostAiLogin.mockResolvedValue(status({ signedIn: false, signIn: { state: "running" } }));
    current.signIn();
    await vi.waitFor(() => expect(current.status?.signIn.state).toBe("running"));
    expect(current.signedIn).toBe(false);

    // Finished while the window was in the background: the focus refetch picks it up.
    focusManager.setFocused(false);
    mocks.getHostAiLogin.mockResolvedValue(status({ signIn: { state: "succeeded" } }));
    focusManager.setFocused(true);
    await vi.waitFor(() => expect(current.signedInHere).toBe(true));
  });

  it("does not let a poll sent during an action overwrite its answer", async () => {
    mocks.getHostAiLogin.mockResolvedValueOnce(status({ signedIn: false, signIn: { state: "running" } }));
    render();
    await vi.waitFor(() => expect(current.status?.signIn.state).toBe("running"));

    const cancelled = deferred<HostAiLoginStatus>();
    mocks.cancelHostAiLogin.mockReturnValue(cancelled.promise);
    current.cancel();
    await vi.waitFor(() => expect(mocks.cancelHostAiLogin).toHaveBeenCalled());
    const slowPoll = deferred<HostAiLoginStatus>();
    mocks.getHostAiLogin.mockReturnValueOnce(slowPoll.promise);
    void client.refetchQueries({ queryKey: queryKeys.agents.hostLogin("company-1", "claude_local") });
    await vi.waitFor(() => expect(mocks.getHostAiLogin).toHaveBeenCalledTimes(2));

    cancelled.resolve(status({ signedIn: false, signIn: { state: "cancelled" } }));
    await vi.waitFor(() => expect(current.status?.signIn.state).toBe("cancelled"));
    slowPoll.resolve(status({ signedIn: false, signIn: { state: "running" } }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(current.status?.signIn.state).toBe("cancelled");
  });

  it("writes an action's answer to the adapter it was started for", async () => {
    mocks.getHostAiLogin.mockImplementation(async (_company: string, adapterType: HostAiLoginStatus["adapterType"]) =>
      status({ adapterType, signedIn: false, signIn: { state: adapterType === "claude_local" ? "running" : "idle" } }));
    render("claude_local");
    await vi.waitFor(() => expect(current.status?.signIn.state).toBe("running"));

    const cancelled = deferred<HostAiLoginStatus>();
    mocks.cancelHostAiLogin.mockReturnValue(cancelled.promise);
    current.cancel();
    await vi.waitFor(() => expect(mocks.cancelHostAiLogin).toHaveBeenCalledWith("company-1", "claude_local"));
    render("codex_local");
    await vi.waitFor(() => expect(current.status?.adapterType).toBe("codex_local"));

    cancelled.resolve(status({ signedIn: false, signIn: { state: "cancelled" } }));
    await vi.waitFor(() =>
      expect(client.getQueryData<HostAiLoginStatus>(queryKeys.agents.hostLogin("company-1", "claude_local"))?.signIn.state).toBe("cancelled"));
    expect(current.status?.adapterType).toBe("codex_local");
    expect(current.status?.signIn.state).toBe("idle");
  });

  it("keeps a failed poll visible over older data until a poll succeeds", async () => {
    mocks.getHostAiLogin.mockResolvedValueOnce(status());
    render();
    await vi.waitFor(() => expect(current.signedIn).toBe(true));

    mocks.getHostAiLogin.mockRejectedValueOnce(new Error("Server unreachable"));
    await client.refetchQueries({ queryKey: queryKeys.agents.hostLogin("company-1", "claude_local") });
    await vi.waitFor(() => expect(current.error).toBeTruthy());
    expect(current.status?.account).toBe("owner@example.test");

    mocks.getHostAiLogin.mockResolvedValueOnce(status());
    current.recheck();
    await vi.waitFor(() => expect(current.error).toBeNull());
  });

  it("shows why an action failed", async () => {
    mocks.getHostAiLogin.mockResolvedValue(status({ signedIn: false }));
    mocks.startHostAiLogin.mockRejectedValue(new Error("Sign-in could not start"));
    render();
    await vi.waitFor(() => expect(current.status).toBeDefined());
    current.signIn();
    await vi.waitFor(() => expect(current.error).toContain("Sign-in could not start"));
    expect(current.signedInHere).toBe(false);
  });

  it("drops an action's error once the PC is signed in, and never shows it for the other tool", async () => {
    mocks.getHostAiLogin.mockImplementation(async (_company: string, adapterType: HostAiLoginStatus["adapterType"]) => status({ adapterType, signedIn: false }));
    mocks.startHostAiLogin.mockRejectedValue(new Error("Sign-in could not start"));
    render("claude_local");
    await vi.waitFor(() => expect(current.status).toBeDefined());
    current.signIn();
    await vi.waitFor(() => expect(current.error).toContain("Sign-in could not start"));

    render("codex_local");
    await vi.waitFor(() => expect(current.status?.adapterType).toBe("codex_local"));
    expect(current.error).toBeNull();

    render("claude_local");
    expect(current.error).toContain("Sign-in could not start");
    mocks.getHostAiLogin.mockResolvedValue(status());
    await client.refetchQueries({ queryKey: queryKeys.agents.hostLogin("company-1", "claude_local") });
    await vi.waitFor(() => expect(current.signedIn).toBe(true));
    expect(current.error).toBeNull();
  });

  it("notices a sign-in made in another window as soon as this one has the focus", async () => {
    mocks.getHostAiLogin.mockResolvedValue(status({ signedIn: false }));
    render();
    await vi.waitFor(() => expect(current.status?.signedIn).toBe(false));
    mocks.getHostAiLogin.mockResolvedValue(status());
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(current.signedIn).toBe(true));
  });

  it("tells while it is checking again and while a sign-in is starting", async () => {
    mocks.getHostAiLogin.mockResolvedValueOnce(status({ signedIn: false }));
    render();
    await vi.waitFor(() => expect(current.status).toBeDefined());
    const answer = deferred<HostAiLoginStatus>();
    mocks.getHostAiLogin.mockReturnValueOnce(answer.promise);
    current.recheck();
    await vi.waitFor(() => expect(current.rechecking).toBe(true));
    answer.resolve(status({ signedIn: false }));
    await vi.waitFor(() => expect(current.rechecking).toBe(false));

    const started = deferred<HostAiLoginStatus>();
    mocks.startHostAiLogin.mockReturnValue(started.promise);
    current.signIn();
    await vi.waitFor(() => expect(current.starting).toBe(true));
    started.resolve(status({ signedIn: false, signIn: { state: "running" } }));
    await vi.waitFor(() => expect(current.starting).toBe(false));
  });
});
