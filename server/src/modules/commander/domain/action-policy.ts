/**
 * Which requests of the commander happen at once (`now`), which wait for the
 * operator's word (`ask`), and which it may never make (`never`). Paths are
 * those of the API router, without "/api", with their query.
 */
export type ActionClass = "now" | "ask" | "never";
export interface ActionVerdict {
  class: ActionClass;
  /** Why it is `never`. */
  reason: string | null;
}

const SIGN_IN = "Sign-in, sign-out and sessions are not open to the commander.";
const REFUSED: Array<[RegExp, string]> = [
  [/^\/commander(\/|$)/, "The commander's own settings, files and confirmations are the operator's alone."],
  [/^\/(auth|cli-auth|board-claim)(\/|$)/, SIGN_IN],
  [/\/(host-login|login-sessions|setup-token-login-sessions|claude-login|oauth|sign-in|machine-sign-in|device-login|login-handoff|start-authorization)(\/|$)/, SIGN_IN],
  [/^\/companies\/[^/]+\/ai-connections\/(local|login)(\/|$)/, SIGN_IN],
  [/^\/board-api-keys(\/|$)|\/me\/user-secrets(\/|$)|^\/agents\/me(\/|$)/, "The operator's own keys and credentials are not open to the commander."],
  [/\/events\/(stream|wait)$|\/bridge\/stream\/|^\/board\/chat\/stream$|\/skill-sources\/discover$/, "This answer is a stream that does not end."],
  [/^\/(assets|attachments)\/[^/]+\/content$|\/file-resources\/content$|^\/computer-transfers\/|\/upload-sessions(\/|$)|^\/companies\/import(\/|$)|\/assets\/images$|^\/companies\/[^/]+\/issues\/[^/]+\/attachments$|\/download$|\.(csv|jsonl)$|^\/agent-avatars\/|^\/announcements\/[^/]+\/(image|animation)$/,
    "Files and other binary data cannot be sent or read here; open the page in the app instead."],
];

// A path with its query; every segment plain, so no "..", no "//", no scheme or host.
const PLAIN_PATH = /^(\/[A-Za-z0-9._~!$&'()*+,;=:@%-]+)+\/?(\?[^#\s]*)?$/;

/** Why the commander may not send this request at all, whatever it was told, or null. */
export function refusal(method: string, path: string): string | null {
  const route = path.split("?")[0]!;
  if (!PLAIN_PATH.test(path) || route.split("/").some((part) => part === "." || part === "..") || /%(2f|5c|2e|00)/i.test(route)) {
    return "Only a plain API path such as /companies/{id}/issues can be called.";
  }
  if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) return "Only GET, POST, PUT, PATCH and DELETE can be sent.";
  return REFUSED.find(([pattern]) => pattern.test(route))?.[1] ?? null;
}

/** Requests whose answer holds a secret's value, which must never reach a model. */
const REVEALS = [
  /^POST .*\/reveal$/,
  /^POST \/agents\/[^/]+\/keys$/,
  /^POST \/tool-gateway\/gateways\/[^/]+\/tokens$/,
  /^POST \/join-requests\/[^/]+\/claim-api-key$/,
  /^POST \/environment-custom-image-setup-sessions\/[^/]+\/terminal-session-token$/,
  /^POST \/chat-endpoints\/[^/]+\/setup-secret$/,
  /^POST \/routine-triggers\/[^/]+\/rotate-secret$/,
  /^GET \/agent-setup-progress\/[^/]+\/oauth-client$/,
];

/**
 * Ordinary work, done at once when the operator asks for it: tasks, comments,
 * chat messages, projects, goals, labels, routines, documents, waking, pausing
 * and resuming an agent, stopping runs and the emergency stop. Everything else
 * that changes something waits for the operator, also what is not known yet.
 */
export const ORDINARY_OPERATIONS = [
  "POST /companies/{companyId}/issues",
  "POST /companies/{companyId}/issues/batch",
  "PATCH /issues/{id}",
  "PUT /issues/{id}/title",
  "POST /issues/{id}/children",
  "POST /issues/{id}/assign",
  "POST /issues/{id}/cancel",
  "POST /issues/{id}/reopen",
  "POST /issues/{id}/retry",
  "POST /issues/{id}/dependencies",
  "PATCH /issues/{id}/kv-labels",
  "POST /issues/{id}/comments",
  "PUT /issues/{id}/documents/{key}",
  "POST /approvals/{id}/comments",
  "POST /companies/{companyId}/chats/{agentRef}",
  "POST /companies/{companyId}/projects",
  "PATCH /projects/{id}",
  "POST /companies/{companyId}/goals",
  "PATCH /goals/{id}",
  "POST /companies/{companyId}/labels",
  "PATCH /labels/{labelId}",
  "POST /companies/{companyId}/routines",
  "PATCH /routines/{id}",
  "POST /routines/{id}/run",
  "POST /agents/{id}/wakeup",
  "POST /agents/{id}/pause",
  "POST /agents/{id}/resume",
  "POST /heartbeat-runs/{runId}/cancel",
  "POST /companies/{companyId}/emergency-stop",
] as const;

/** In ORDINARY_OPERATIONS but not in the OpenAPI document: the chat route is registered in a loop over GET and POST. */
export const UNDOCUMENTED_ORDINARY_OPERATIONS: ReadonlySet<string> = new Set(["POST /companies/{companyId}/chats/{agentRef}"]);

const ordinary = ORDINARY_OPERATIONS.map((entry) => {
  const [method, template] = entry.split(" ") as [string, string];
  return { method, pattern: new RegExp("^" + template.replace(/\{[^}]+\}/g, "[^/]+") + "$") };
});

/**
 * What ordinary work says. Any other field makes it wait: what archives or
 * hides, who may see or act, environment variables, folders and commands on
 * this computer, how agents run, and what this list does not know yet.
 */
const ORDINARY_FIELDS: ReadonlySet<string> = new Set([
  // What it is, and where it belongs.
  "title", "name", "description", "text", "body", "format", "comment", "summary", "reason", "changeSummary", "baseRevisionId",
  "acceptanceCriteria", "color", "icon", "level", "channel", "board",
  "projectId", "goalId", "goalIds", "parentId", "parentIssueId", "folderId",
  // Its state, who does it and what it waits for.
  "status", "priority", "workMode", "targetDate", "reopen", "resume", "interrupt", "keepStatus", "onlyIfProvisional",
  "assignee", "assigneeAgentId", "assigneeUserId", "unassign", "leadAgentId", "ownerAgentId",
  "blockedByIssueIds", "blockParentUntilDone", "add", "remove", "needs", "for", "key", "tasks",
  "labels", "labelIds", "tagLabels", "kvLabels", "labelKey", "labelValue", "set", "unset", "if",
  // Routines and runs.
  "schedule", "concurrencyPolicy", "catchUpPolicy", "activityGatePolicy", "activityGateScope", "variables", "payload",
  "source", "triggerId", "triggerDetail", "forceFreshSession", "failedRunId", "observedRunId", "retryAction",
  // So that a repeat does nothing twice.
  "idempotencyKey", "clientRequestId", "commentClientRequestId", "allowDuplicate", "expectedStatusVersion",
]);

const STOPS = [/^POST \/companies\/[^/]+\/emergency-stop$/, /^POST \/heartbeat-runs\/[^/]+\/cancel$/];

/**
 * What may not follow words that were perhaps meant for somebody else: every
 * change, however ordinary, except stopping work, which nothing holds up.
 */
export const needsClearWord = (method: string, path: string): boolean => method !== "GET" && !STOPS.some((stop) => stop.test(`${method} ${path}`));

/** The fields that ordinary work does not have, for which a request waits. */
export function unusualFields(body: object): string[] {
  return Object.entries(body).filter(([field, value]) => value !== undefined && !(
    ORDINARY_FIELDS.has(field)
    && !(field === "status" && value === "archived")
    // A batch holds more of the same.
    && (field !== "tasks" || (Array.isArray(value) && value.every(isOrdinary)))
  )).map(([field]) => field);
}

function isOrdinary(body: unknown): boolean {
  return body === undefined || body === null || (typeof body === "object" && !Array.isArray(body) && unusualFields(body).length === 0);
}

export function classifyAction(method: string, path: string, body?: unknown): ActionVerdict {
  const refused = refusal(method, path);
  if (refused) return { class: "never", reason: refused };
  const route = path.split("?")[0]!.replace(/\/$/, "");
  if (REVEALS.some((pattern) => pattern.test(`${method} ${route}`))) {
    return { class: "never", reason: "The answer would hold a secret's value, which the commander must never see." };
  }
  if (method === "GET") return { class: "now", reason: null };
  const known = ordinary.some((entry) => entry.method === method && entry.pattern.test(route));
  return { class: known && isOrdinary(body) ? "now" : "ask", reason: null };
}
