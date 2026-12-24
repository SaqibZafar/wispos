// @vitest-environment jsdom

import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CompanyProvider } from "../context/CompanyContext";
import { DialogProvider, useDialog } from "../context/DialogContext";
import { onboardingDraftStorage } from "../lib/onboarding-state";
import { OnboardingWizard } from "./OnboardingWizard";

const COMPANY = { id: "company-first", name: "First Co", issuePrefix: "FIR", status: "active" };
const DRAFT_CEO = {
  id: "agent-ceo", companyId: COMPANY.id, name: "CEO", role: "ceo", status: "paused", pauseReason: "setup",
  adapterType: "claude_local", adapterConfig: {}, runtimeConfig: {}, metadata: { setupAdapterPending: false },
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const originalFetch = window.fetch;
const originalDraftStorage = { ...onboardingDraftStorage };
const originalActEnvironment = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
let root: Root | null = null;
let dialogs: ReturnType<typeof useDialog> | null = null;
let draft: string | null = null;
let created: Array<Record<string, unknown>> = [];

async function waitFor<T>(read: () => T | null | undefined | false, label: string): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}: ${document.body.textContent?.slice(0, 600)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const wizard = () => document.querySelector("[data-testid=onboarding-wizard]");
const button = (label: string) => [...document.querySelectorAll("button")]
  .find((candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent?.trim()) === label);
const nameField = () => wizard()?.querySelector<HTMLInputElement>("input");

function Dialogs() {
  dialogs = useDialog();
  return null;
}

async function mount({ cloud = false } = {}) {
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    if (pathname.endsWith("/health")) {
      return json({ status: "ok", deploymentMode: "local_trusted", ...(cloud ? { cloud: { cloudBaseUrl: "https://cloud.example.test" } } : {}) });
    }
    if (pathname.endsWith("/companies")) {
      if (method === "GET") return json([COMPANY]);
      created.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return json({ id: "company-second", name: "Second Co", issuePrefix: "SEC", status: "active" }, 201);
    }
    if (pathname.endsWith("/agents")) return json(pathname.includes(COMPANY.id) ? [DRAFT_CEO] : []);
    if (pathname.includes(`/agents/${DRAFT_CEO.id}`)) return json(DRAFT_CEO);
    if (pathname.endsWith("/ai-connections")) return json({ currentUserId: "user-1", canManageConnections: true, connections: [] });
    if (pathname.endsWith("/adapters")) {
      return json([{
        type: "claude_local", label: "Claude Code", defaultRunner: "legacy", source: "builtin", modelsCount: 0, loaded: true, disabled: false,
        supportedRunners: ["legacy"], capabilities: { supportsInstructionsBundle: true, supportsSkills: true, supportsLocalAgentJwt: true },
      }]);
    }
    if (/\/(environments|models|secrets|user-secrets)$/.test(pathname)) return json([]);
    return json({});
  }) as typeof window.fetch;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  root.render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <CompanyProvider>
          <DialogProvider>
            <Dialogs />
            <OnboardingWizard />
          </DialogProvider>
        </CompanyProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
  return waitFor(() => dialogs, "the dialogs");
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  created = [];
  dialogs = null;
  // The setup was left halfway: its organization and unfinished agent exist.
  draft = JSON.stringify({
    createdCompanyId: COMPANY.id, companyName: COMPANY.name, agentName: "CEO", step: 4, setupAgentId: DRAFT_CEO.id,
    adapterType: "claude_local", credentialMode: "subscription",
  });
  onboardingDraftStorage.read = () => draft;
  onboardingDraftStorage.write = (value) => { draft = value; };
  onboardingDraftStorage.clear = () => { draft = null; };
});

afterEach(() => {
  root?.unmount();
  root = null;
  document.body.innerHTML = "";
  window.fetch = originalFetch;
  Object.assign(onboardingDraftStorage, originalDraftStorage);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = originalActEnvironment;
});

describe("leaving the setup", () => {
  it("closes from the connect step, keeps the unfinished agent, and picks it up again", async () => {
    const { openOnboarding } = await mount();
    openOnboarding({ initialStep: 4, companyId: COMPANY.id });
    await waitFor(() => button("Claude"), "the connect step");

    (await waitFor(() => button("Close setup"), "Close setup")).click();
    await waitFor(() => !wizard(), "the setup to close");
    expect(JSON.parse(draft!)).toMatchObject({ createdCompanyId: COMPANY.id, setupAgentId: DRAFT_CEO.id, agentName: "CEO", step: 4 });

    openOnboarding({ initialStep: 4, companyId: COMPANY.id });
    await waitFor(() => button("Claude"), "the connect step again");
    expect(wizard()!.textContent).toContain("CEO");
  }, 20_000);

  it("closes from the first question", async () => {
    draft = null;
    (await mount()).openOnboarding({ initialStep: 1 });
    await waitFor(nameField, "the name field");
    (await waitFor(() => button("Close setup"), "Close setup")).click();
    await waitFor(() => !wizard(), "the setup to close");
  }, 20_000);

  it("stays without an exit on a managed stack, where nothing works before a model is connected", async () => {
    (await mount({ cloud: true })).openOnboarding({ initialStep: 4, companyId: COMPANY.id });
    await waitFor(() => button("Claude"), "the connect step");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(button("Close setup")).toBeUndefined();
  }, 20_000);
});

describe("a new organization while another one's setup is unfinished", () => {
  it("starts empty and creates the new organization", async () => {
    (await mount()).openOnboarding({ initialStep: 1 });
    const field = await waitFor(nameField, "the name field");
    await waitFor(() => nameField()?.value === "", "an empty name");
    expect(wizard()!.textContent).not.toContain("CEO");

    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "Second Co");
    field.dispatchEvent(new Event("input", { bubbles: true }));
    (await waitFor(() => { const next = button("Continue"); return next && !next.disabled ? next : null; }, "Continue")).click();
    await waitFor(() => created.length, "the new organization");
    expect(created).toEqual([{ name: "Second Co" }]);
  }, 20_000);
});
