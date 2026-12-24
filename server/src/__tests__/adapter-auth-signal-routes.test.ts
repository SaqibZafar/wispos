import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The cheap host-local authentication-signal route. It reads no sandbox and
// runs no shell command or model process, so every test drives it through a
// plain in-process Express app with fake services -- no database, no
// sandbox provider, and no adapter execution.

const COMPANY_1 = "company-1";
const OTHER_COMPANY = "company-2";
const OWNER_A = "user-a";
const ENVIRONMENT_1 = "11111111-1111-4111-8111-111111111111";

const mockAgentService = vi.hoisted(() => ({
  getById: vi.fn(),
  getChainOfCommand: vi.fn(async () => []),
}));

const mockAccessService = vi.hoisted(() => ({
  canUser: vi.fn(),
  decide: vi.fn(),
  hasPermission: vi.fn(),
  getMembership: vi.fn(async () => null),
  listPrincipalGrants: vi.fn(async () => []),
}));

const mockSecretService = vi.hoisted(() => ({
  normalizeAdapterConfigForPersistence: vi.fn(async (_companyId: string, config: Record<string, unknown>) => config),
  resolveAdapterConfigForRuntime: vi.fn(async (_companyId: string, config: Record<string, unknown>) => ({ config })),
  collectMissingRuntimeBindings: vi.fn(async () => [] as Array<Record<string, unknown>>),
  resolveEnvBindings: vi.fn(async () => ({
    env: {} as Record<string, string>,
    secretKeys: new Set<string>(),
    manifest: [],
  })),
  readClaudeOAuthUserSecretStatus: vi.fn(async () => null as { secretId: string; latestVersion: number } | null),
}));

const mockEnvironmentService = vi.hoisted(() => ({
  getById: vi.fn(),
  releaseLease: vi.fn(),
  listBoundCompanyIds: vi.fn(async () => [] as string[]),
}));

const mockEnvironmentRuntime = vi.hoisted(() => ({
  acquireRunLease: vi.fn(),
  realizeWorkspace: vi.fn(),
  getDriver: vi.fn(() => ({ releaseRunLease: vi.fn(async () => undefined) })),
}));

const mockResolveEnvironmentExecutionTarget = vi.hoisted(() => vi.fn());
const mockInstanceSettingsService = vi.hoisted(() => ({
  getGeneral: vi.fn(async () => ({ censorUsernameInLogs: false })),
  getExperimental: vi.fn(async () => ({ enableManagedSandboxOnly: false })),
}));

// The one host-local Codex readiness predictor the route calls. The test
// controls its resolved value and its failure, so it stays independent of a
// real Codex home on disk.
const mockEvaluateCodexCredentialReadiness = vi.hoisted(() => vi.fn());
const mockLogActivity = vi.hoisted(() => vi.fn());

vi.mock("../services/index.js", () => ({
  agentService: () => mockAgentService,
  agentInstructionsService: () => ({}),
  accessService: () => mockAccessService,
  approvalService: () => ({}),
  builtInAgentService: () => ({ ensureCompanyDefaultAgentGrants: vi.fn() }),
  companySkillService: () => ({
    listRuntimeSkillEntries: vi.fn(async () => []),
    resolveRequestedSkillKeys: vi.fn(async () => []),
  }),
  budgetService: () => ({}),
  heartbeatService: () => ({
    wakeup: vi.fn(),
    cancelActiveForAgent: vi.fn(),
  }),
  ISSUE_LIST_DEFAULT_LIMIT: 50,
  issueApprovalService: () => ({}),
  issueRecoveryActionService: () => ({}),
  issueService: () => ({}),
  logActivity: mockLogActivity,
  syncInstructionsBundleConfigFromFilePath: vi.fn((_agent, config) => config),
  workspaceOperationService: () => ({}),
}));

vi.mock("../services/environments.js", () => ({
  environmentService: () => mockEnvironmentService,
}));

vi.mock("../services/secrets.js", () => ({
  secretService: () => mockSecretService,
}));

vi.mock("../services/environment-runtime.js", () => ({
  environmentRuntimeService: () => mockEnvironmentRuntime,
}));

vi.mock("../services/environment-execution-target.js", () => ({
  resolveEnvironmentExecutionTarget: mockResolveEnvironmentExecutionTarget,
}));

vi.mock("../services/instance-settings.js", () => ({
  instanceSettingsService: () => mockInstanceSettingsService,
}));

vi.mock("@paperclipai/adapter-codex-local/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@paperclipai/adapter-codex-local/server")>();
  return {
    ...actual,
    evaluateCodexCredentialReadiness: mockEvaluateCodexCredentialReadiness,
  };
});

let currentActor: Record<string, unknown>;
let agentRoutes: typeof import("../routes/agents.js").agentRoutes;
let errorHandler: typeof import("../middleware/index.js").errorHandler;

function boardActor(userId: string, companyIds: string[] = [COMPANY_1, OTHER_COMPANY]): Record<string, unknown> {
  return {
    type: "board",
    userId,
    companyIds,
    source: "local_implicit",
    isInstanceAdmin: false,
  };
}

async function createApp(options: Parameters<typeof agentRoutes>[1] = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { actor: unknown }).actor = currentActor;
    next();
  });
  app.use("/api", agentRoutes({} as never, options));
  app.use(errorHandler);
  return app;
}

const authSignalPath = (companyId: string, type: string, environmentId?: string) =>
  `/api/companies/${companyId}/adapters/${type}/auth-signal${environmentId ? `?environmentId=${environmentId}` : ""}`;

describe("adapter auth-signal route", () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    currentActor = boardActor(OWNER_A);
    mockAccessService.decide.mockResolvedValue({
      allowed: true,
      reason: "allow_explicit_grant",
      explanation: "Allowed by test grant",
    });
    mockEnvironmentService.getById.mockResolvedValue({
      id: ENVIRONMENT_1,
      companyId: COMPANY_1,
      name: "Sandbox QA",
      driver: "sandbox",
      status: "active",
      config: { provider: "fake-plugin" },
      envVars: {},
    });
    mockEnvironmentService.listBoundCompanyIds.mockResolvedValue([]);
    mockSecretService.resolveEnvBindings.mockResolvedValue({
      env: {},
      secretKeys: new Set<string>(),
      manifest: [],
    });
    mockSecretService.readClaudeOAuthUserSecretStatus.mockResolvedValue(null);
    mockEvaluateCodexCredentialReadiness.mockResolvedValue({
      managed: true,
      authMode: "subscription",
      ready: false,
      effectiveHome: "/tmp/codex-home",
      sharedSourceHome: "/tmp/codex-shared-home",
    });
    const [routes, middleware] = await Promise.all([
      vi.importActual<typeof import("../routes/agents.js")>("../routes/agents.js"),
      vi.importActual<typeof import("../middleware/index.js")>("../middleware/index.js"),
    ]);
    agentRoutes = routes.agentRoutes;
    errorHandler = middleware.errorHandler;
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("returns present for codex_local when the readiness predictor reports ready", async () => {
    mockEvaluateCodexCredentialReadiness.mockResolvedValueOnce({
      managed: true,
      authMode: "subscription",
      ready: true,
      effectiveHome: "/tmp/codex-home",
      sharedSourceHome: "/tmp/codex-shared-home",
    });
    const app = await createApp();

    const res = await request(app).get(authSignalPath(COMPANY_1, "codex_local"));

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ status: "present" });
    expect(mockEvaluateCodexCredentialReadiness).toHaveBeenCalledWith(
      expect.objectContaining({ companyId: COMPANY_1 }),
    );
  });

  it("returns absent for codex_local when the readiness predictor reports not ready", async () => {
    mockEvaluateCodexCredentialReadiness.mockResolvedValueOnce({
      managed: true,
      authMode: "subscription",
      ready: false,
      effectiveHome: "/tmp/codex-home",
      sharedSourceHome: "/tmp/codex-shared-home",
    });
    const app = await createApp();

    const res = await request(app).get(authSignalPath(COMPANY_1, "codex_local"));

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ status: "absent" });
  });

  it("returns unknown for codex_local when the readiness predictor throws", async () => {
    mockEvaluateCodexCredentialReadiness.mockRejectedValueOnce(new Error("boom"));
    const app = await createApp();

    const res = await request(app).get(authSignalPath(COMPANY_1, "codex_local"));

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ status: "unknown" });
  });

  it("returns unknown for codex_local on a sandbox environment even when the host reports ready", async () => {
    // The host readiness predictor is ready, but the selected sandbox holds no
    // credential of its own. The route must not let the unrelated host login
    // hide the sandbox's own sign-in panel.
    mockEvaluateCodexCredentialReadiness.mockResolvedValueOnce({
      managed: true,
      authMode: "subscription",
      ready: true,
      effectiveHome: "/tmp/codex-home",
      sharedSourceHome: "/tmp/codex-shared-home",
    });
    const app = await createApp();

    const res = await request(app).get(authSignalPath(COMPANY_1, "codex_local", ENVIRONMENT_1));

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ status: "unknown" });
    expect(mockEvaluateCodexCredentialReadiness).not.toHaveBeenCalled();
  });

  it.each(["claude_local", "codex_local"])(
    "returns unknown for %s on a plugin environment without reading the host",
    async (type) => {
      mockEnvironmentService.getById.mockResolvedValue({
        id: ENVIRONMENT_1,
        companyId: COMPANY_1,
        name: "Agent computer",
        driver: "plugin",
        status: "active",
        config: { pluginKey: "computer-plugin", driverKey: "tasks", driverConfig: {} },
        envVars: { CLAUDE_CODE_OAUTH_TOKEN: { type: "plain", value: "token" } },
      });
      mockEvaluateCodexCredentialReadiness.mockResolvedValue({
        managed: true,
        authMode: "subscription",
        ready: true,
        effectiveHome: "/tmp/codex-home",
        sharedSourceHome: "/tmp/codex-shared-home",
      });
      const app = await createApp();

      const res = await request(app).get(authSignalPath(COMPANY_1, type, ENVIRONMENT_1));

      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toEqual({ status: "unknown" });
      expect(mockEvaluateCodexCredentialReadiness).not.toHaveBeenCalled();
      expect(mockSecretService.resolveEnvBindings).not.toHaveBeenCalled();
      expect(mockSecretService.readClaudeOAuthUserSecretStatus).not.toHaveBeenCalled();
    },
  );

  it("returns present for codex_local on a sandbox environment that holds its own API key", async () => {
    mockEnvironmentService.getById.mockResolvedValue({
      id: ENVIRONMENT_1,
      companyId: COMPANY_1,
      name: "Sandbox QA",
      driver: "sandbox",
      status: "active",
      config: { provider: "fake-plugin" },
      envVars: {
        OPENAI_API_KEY: { type: "secret_ref", secretId: "secret-1" },
      },
    });
    mockSecretService.resolveEnvBindings.mockResolvedValueOnce({
      env: { OPENAI_API_KEY: "resolved-key" },
      secretKeys: new Set(["OPENAI_API_KEY"]),
      manifest: [],
    });
    const app = await createApp();

    const res = await request(app).get(authSignalPath(COMPANY_1, "codex_local", ENVIRONMENT_1));

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ status: "present" });
    expect(mockEvaluateCodexCredentialReadiness).not.toHaveBeenCalled();
  });

  it("uses the host readiness predictor for codex_local on a local-driver environment", async () => {
    mockEnvironmentService.getById.mockResolvedValue({
      id: ENVIRONMENT_1,
      companyId: COMPANY_1,
      name: "Local host",
      driver: "local",
      status: "active",
      config: {},
      envVars: {},
    });
    mockEvaluateCodexCredentialReadiness.mockResolvedValueOnce({
      managed: true,
      authMode: "subscription",
      ready: true,
      effectiveHome: "/tmp/codex-home",
      sharedSourceHome: "/tmp/codex-shared-home",
    });
    const app = await createApp();

    const res = await request(app).get(authSignalPath(COMPANY_1, "codex_local", ENVIRONMENT_1));

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ status: "present" });
    expect(mockEvaluateCodexCredentialReadiness).toHaveBeenCalledWith(
      expect.objectContaining({ companyId: COMPANY_1 }),
    );
  });

  it("returns present for claude_local when the environment holds a non-empty token", async () => {
    mockEnvironmentService.getById.mockResolvedValue({
      id: ENVIRONMENT_1,
      companyId: COMPANY_1,
      name: "Sandbox QA",
      driver: "sandbox",
      status: "active",
      config: { provider: "fake-plugin" },
      envVars: {
        CLAUDE_CODE_OAUTH_TOKEN: { type: "secret_ref", secretId: "secret-1" },
      },
    });
    mockSecretService.resolveEnvBindings.mockResolvedValueOnce({
      env: { CLAUDE_CODE_OAUTH_TOKEN: "resolved-token" },
      secretKeys: new Set(["CLAUDE_CODE_OAUTH_TOKEN"]),
      manifest: [],
    });
    const app = await createApp();

    const res = await request(app).get(authSignalPath(COMPANY_1, "claude_local", ENVIRONMENT_1));

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ status: "present" });
    expect(mockSecretService.readClaudeOAuthUserSecretStatus).not.toHaveBeenCalled();
  });

  it("returns present for claude_local when the owner holds a stored login and the environment holds no key", async () => {
    mockSecretService.readClaudeOAuthUserSecretStatus.mockResolvedValueOnce({
      secretId: "secret-1",
      latestVersion: 1,
    });
    const app = await createApp();

    const res = await request(app).get(authSignalPath(COMPANY_1, "claude_local", ENVIRONMENT_1));

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ status: "present" });
    expect(mockSecretService.readClaudeOAuthUserSecretStatus).toHaveBeenCalledWith(COMPANY_1, OWNER_A);
  });

  it("returns absent for claude_local when neither source holds a value", async () => {
    const app = await createApp();

    const res = await request(app).get(authSignalPath(COMPANY_1, "claude_local"));

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ status: "absent" });
  });

  it("returns unknown for an adapter type that has no cheap signal", async () => {
    const app = await createApp();

    const res = await request(app).get(authSignalPath(COMPANY_1, "cursor_local"));

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ status: "unknown" });
    expect(mockEvaluateCodexCredentialReadiness).not.toHaveBeenCalled();
    expect(mockSecretService.readClaudeOAuthUserSecretStatus).not.toHaveBeenCalled();
  });

  it("rejects an environment that belongs to another company", async () => {
    mockEnvironmentService.listBoundCompanyIds.mockResolvedValueOnce([OTHER_COMPANY]);
    const app = await createApp();

    const res = await request(app).get(authSignalPath(COMPANY_1, "claude_local", ENVIRONMENT_1));

    expect(res.status, JSON.stringify(res.body)).toBe(403);
    expect(mockSecretService.resolveEnvBindings).not.toHaveBeenCalled();
    expect(mockSecretService.readClaudeOAuthUserSecretStatus).not.toHaveBeenCalled();
  });

  it("rejects a caller who cannot create agents for the company", async () => {
    mockAccessService.decide.mockResolvedValue({
      allowed: false,
      reason: "deny_no_grant",
      explanation: "Not allowed by any grant",
    });
    const app = await createApp();

    const res = await request(app).get(authSignalPath(COMPANY_1, "claude_local"));

    expect(res.status, JSON.stringify(res.body)).toBe(403);
    expect(mockEnvironmentService.getById).not.toHaveBeenCalled();
    expect(mockSecretService.readClaudeOAuthUserSecretStatus).not.toHaveBeenCalled();
  });

  it("returns a response body that holds only the status field", async () => {
    mockEvaluateCodexCredentialReadiness.mockResolvedValueOnce({
      managed: true,
      authMode: "subscription",
      ready: true,
      effectiveHome: "/tmp/codex-home",
      sharedSourceHome: "/tmp/codex-shared-home",
    });
    const app = await createApp();

    const res = await request(app).get(authSignalPath(COMPANY_1, "codex_local"));

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(Object.keys(res.body)).toEqual(["status"]);
  });

  it("takes no sandbox lease and starts no model process", async () => {
    const app = await createApp();

    const res = await request(app).get(authSignalPath(COMPANY_1, "codex_local", ENVIRONMENT_1));

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(mockEnvironmentRuntime.acquireRunLease).not.toHaveBeenCalled();
    expect(mockResolveEnvironmentExecutionTarget).not.toHaveBeenCalled();
  });

  it.each(["claude_local", "codex_local"])("returns present for %s when this PC's own CLI is signed in", async (type) => {
    // Earlier tests queue one-shot readiness answers that a sandbox read never takes.
    mockEvaluateCodexCredentialReadiness.mockReset();
    mockEvaluateCodexCredentialReadiness.mockResolvedValue({
      managed: true, authMode: "subscription", ready: false, effectiveHome: "/tmp/codex-home", sharedSourceHome: "/tmp/codex-shared-home",
    });
    hostAiLogin.status.mockResolvedValue(hostStatus(type, true));
    const app = await createApp({ hostAiLogin });

    const res = await request(app).get(authSignalPath(COMPANY_1, type));

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ status: "present" });
    expect(hostAiLogin.status).toHaveBeenCalledWith(type);
  });

  it("uses this PC's sign-in for a local-driver environment but never for a sandbox", async () => {
    hostAiLogin.status.mockResolvedValue(hostStatus("claude_local", true));
    const app = await createApp({ hostAiLogin });

    const sandbox = await request(app).get(authSignalPath(COMPANY_1, "claude_local", ENVIRONMENT_1));
    expect(sandbox.body).toEqual({ status: "absent" });
    expect(hostAiLogin.status).not.toHaveBeenCalled();

    mockEnvironmentService.getById.mockResolvedValue({
      id: ENVIRONMENT_1, companyId: COMPANY_1, name: "Local host", driver: "local", status: "active", config: {}, envVars: {},
    });
    const local = await request(app).get(authSignalPath(COMPANY_1, "claude_local", ENVIRONMENT_1));
    expect(local.body).toEqual({ status: "present" });
  });

  it("stays absent when this PC's CLI is signed out", async () => {
    hostAiLogin.status.mockResolvedValue(hostStatus("claude_local", false));
    const app = await createApp({ hostAiLogin });

    const res = await request(app).get(authSignalPath(COMPANY_1, "claude_local"));

    expect(res.body).toEqual({ status: "absent" });
  });
});

const hostAiLogin = {
  status: vi.fn(),
  start: vi.fn(),
  submitCode: vi.fn(),
  cancel: vi.fn(),
  stop: vi.fn(),
};

function hostStatus(adapterType: string, signedIn: boolean | null, state = "idle") {
  return {
    adapterType, signedIn, method: signedIn ? "subscription" : null, account: null, plan: signedIn ? "Max" : null, error: null,
    signIn: { state, url: null, acceptsCode: false, error: null },
  };
}

const hostLoginPath = (type: string, suffix = "") => `/api/companies/${COMPANY_1}/adapters/${type}/host-login${suffix}`;

describe("PC sign-in routes", () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    currentActor = boardActor(OWNER_A);
    mockAccessService.decide.mockResolvedValue({ allowed: true, reason: "allow_explicit_grant", explanation: "Allowed by test grant" });
    hostAiLogin.status.mockResolvedValue(hostStatus("claude_local", true));
    hostAiLogin.start.mockResolvedValue(hostStatus("claude_local", false, "running"));
    hostAiLogin.submitCode.mockResolvedValue(hostStatus("claude_local", false, "running"));
    hostAiLogin.cancel.mockResolvedValue(hostStatus("claude_local", false, "cancelled"));
    const [routes, middleware] = await Promise.all([
      vi.importActual<typeof import("../routes/agents.js")>("../routes/agents.js"),
      vi.importActual<typeof import("../middleware/index.js")>("../middleware/index.js"),
    ]);
    agentRoutes = routes.agentRoutes;
    errorHandler = middleware.errorHandler;
  });

  it("reads the PC's sign-in without caching it", async () => {
    const app = await createApp({ hostAiLogin });

    const res = await request(app).get(hostLoginPath("claude_local"));

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toEqual(hostStatus("claude_local", true));
  });

  it("answers 404 where the deployment or the adapter type does not support it", async () => {
    const unsupported = await request(await createApp()).get(hostLoginPath("claude_local"));
    expect(unsupported.status).toBe(404);
    expect(unsupported.body.error).toContain("desktop app on Windows");

    const otherAdapter = await request(await createApp({ hostAiLogin })).get(hostLoginPath("cursor_local"));
    expect(otherAdapter.status).toBe(404);
    expect(otherAdapter.body.error).toBe("Only Claude Code and Codex can use the sign-in on this PC.");
    expect(hostAiLogin.status).not.toHaveBeenCalled();
  });

  it("rejects a reader who cannot create agents for the company", async () => {
    mockAccessService.decide.mockResolvedValue({ allowed: false, reason: "deny_no_grant", explanation: "Not allowed by any grant" });
    const res = await request(await createApp({ hostAiLogin })).get(hostLoginPath("claude_local"));
    expect(res.status).toBe(403);
    expect(hostAiLogin.status).not.toHaveBeenCalled();
  });

  it("starts a sign-in for a signed-in person and logs only the adapter and outcome", async () => {
    const app = await createApp({ hostAiLogin });

    const res = await request(app).post(hostLoginPath("claude_local", "/sign-in")).send({});

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body.signIn.state).toBe("running");
    expect(hostAiLogin.start).toHaveBeenCalledWith("claude_local");
    expect(mockLogActivity).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      companyId: COMPANY_1, action: "adapter.host_login_started", entityType: "company", entityId: COMPANY_1,
      details: { adapterType: "claude_local", outcome: "running" },
    }));
  });

  it("does not show an agent the person's account or sign-in page", async () => {
    currentActor = { type: "agent", agentId: "agent-1", companyId: COMPANY_1, source: "agent_key" };
    mockAgentService.getById.mockResolvedValueOnce({ id: "agent-1", companyId: COMPANY_1 });
    const res = await request(await createApp({ hostAiLogin })).get(hostLoginPath("claude_local"));
    expect(res.status).toBe(403);
    expect(hostAiLogin.status).not.toHaveBeenCalled();
  });

  it("never lets an agent start, answer or cancel a sign-in", async () => {
    currentActor = { type: "agent", agentId: "agent-1", companyId: COMPANY_1, source: "agent_key" };
    const app = await createApp({ hostAiLogin });

    for (const suffix of ["/sign-in", "/sign-in/code", "/sign-in/cancel"]) {
      const res = await request(app).post(hostLoginPath("claude_local", suffix)).send({ code: "code" });
      expect(res.status, suffix).toBe(403);
    }
    expect(hostAiLogin.start).not.toHaveBeenCalled();
    expect(hostAiLogin.submitCode).not.toHaveBeenCalled();
    expect(hostAiLogin.cancel).not.toHaveBeenCalled();
    expect(mockLogActivity).not.toHaveBeenCalled();
  });

  it("passes the pasted code on, and refuses an empty one", async () => {
    const app = await createApp({ hostAiLogin });

    expect((await request(app).post(hostLoginPath("claude_local", "/sign-in/code")).send({ code: "  " })).status).toBe(400);
    const res = await request(app).post(hostLoginPath("claude_local", "/sign-in/code")).send({ code: " the-code " });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(hostAiLogin.submitCode).toHaveBeenCalledWith("claude_local", "the-code");
    expect(JSON.stringify(mockLogActivity.mock.calls)).not.toContain("the-code");
  });

  it("answers 409 when no sign-in waits for a code", async () => {
    const { HostAiLoginConflictError } = await vi.importActual<typeof import("../services/host-ai-login.js")>("../services/host-ai-login.js");
    hostAiLogin.submitCode.mockRejectedValue(new HostAiLoginConflictError("No sign-in is waiting for a code. Start the sign-in again."));
    const app = await createApp({ hostAiLogin });

    const res = await request(app).post(hostLoginPath("codex_local", "/sign-in/code")).send({ code: "code" });

    expect(res.status).toBe(409);
    expect(res.body.error).toBe("No sign-in is waiting for a code. Start the sign-in again.");
  });

  it("cancels the running sign-in", async () => {
    const app = await createApp({ hostAiLogin });

    const res = await request(app).post(hostLoginPath("codex_local", "/sign-in/cancel")).send({});

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(hostAiLogin.cancel).toHaveBeenCalledWith("codex_local");
    expect(mockLogActivity).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      action: "adapter.host_login_cancelled", details: { adapterType: "codex_local", outcome: "cancelled" },
    }));
  });
});

vi.mock("../services/agent-lifecycle.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/agent-lifecycle.js")>();
  return { ...actual, createAgentLifecycle: () => ({
  }) };
});
