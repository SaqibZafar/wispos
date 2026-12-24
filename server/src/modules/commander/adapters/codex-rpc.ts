import type { Readable, Writable } from "node:stream";

type Json = Record<string, unknown>;
const record = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : {});

const DECLINED = "WispOS does not allow this here.";

/**
 * The answer to a request of the app-server, given at once so that it never
 * waits. Approvals and an MCP server's questions are declined: the commander
 * has no shell or files, and its own tools need no approval. Anything else,
 * such as a question for the person, is an error.
 */
export function answerServerRequest(method: string): { result: unknown } | { error: { code: number; message: string } } {
  switch (method) {
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval":
      return { result: { decision: "decline" } };
    case "execCommandApproval":
    case "applyPatchApproval":
      return { result: { decision: { denied: { rejection: DECLINED } } } };
    case "mcpServer/elicitation/request":
      return { result: { action: "decline", content: null, _meta: null } };
    default:
      return { error: { code: -32601, message: DECLINED } };
  }
}

/**
 * JSON-RPC lines with `codex app-server`. A line with a method and an id is a
 * request of the app-server, whose ids are its own and may equal ours; one
 * with an id and no method answers one of ours.
 */
export class CodexRpc {
  private nextId = 1;
  private buffer = "";
  private failure: Error | null = null;
  private readonly pending = new Map<number, { resolve(result: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout }>();

  constructor(
    stdout: Readable,
    private readonly stdin: Writable,
    private readonly onNotification: (method: string, params: Json) => void,
  ) {
    stdout.setEncoding("utf8");
    stdout.on("data", (chunk: string) => this.read(chunk));
    stdin.on("error", () => undefined);
  }

  request<T = Json>(method: string, params: unknown, timeoutMs: number): Promise<T> {
    if (this.failure) return Promise.reject(this.failure);
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex did not answer ${method}.`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (result: unknown) => void, reject, timer });
      this.write({ id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.write({ method, params });
  }

  /** Every request still waiting fails with this error, and so does every later one. */
  fail(error: Error): void {
    this.failure ??= error;
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(this.failure);
    }
    this.pending.clear();
  }

  private write(message: Json): void {
    if (this.stdin.writable) this.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private read(chunk: string): void {
    this.buffer += chunk;
    let index: number;
    while ((index = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (!line) continue;
      let message: Json;
      try {
        message = record(JSON.parse(line));
      } catch {
        continue;
      }
      this.handle(message);
    }
  }

  private handle(message: Json): void {
    const { id, method } = message;
    if (typeof method === "string") {
      if (typeof id === "string" || typeof id === "number") this.write({ id, ...answerServerRequest(method) });
      else this.onNotification(method, record(message.params));
      return;
    }
    if (typeof id !== "number") return;
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (message.error !== undefined) {
      const error = record(message.error);
      pending.reject(new Error(typeof error.message === "string" ? error.message : "Codex refused the request."));
    } else pending.resolve(message.result);
  }
}
