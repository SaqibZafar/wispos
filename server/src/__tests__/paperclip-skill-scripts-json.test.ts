import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The skill's shell helpers build and read JSON with jq when it is installed and
// with node otherwise (native Windows has no jq). Each helper runs both ways
// against a local fake API; the node run hides jq even where it is installed.
const SCRIPTS = path.resolve("skills/paperclip/scripts");
const NEEDED = ["awk", "basename", "cat", "curl", "file", "ln", "mkdir", "mktemp", "node", "readlink", "rm", "rmdir", "sed", "sha256sum", "sleep", "tr"];

function which(command: string): string {
  try {
    return execFileSync("bash", ["-c", 'command -v "$1"', "_", command], { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

const hasJq = which("jq") !== "";

interface Recorded {
  method: string;
  url: string;
  body: string;
  authorization?: string;
}

async function startApi(respond: (request: Recorded) => { status?: number; json?: unknown }) {
  const requests: Recorded[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => {
      const recorded = { method: req.method ?? "", url: req.url ?? "", body: Buffer.concat(chunks).toString("utf8"), authorization: req.headers.authorization };
      requests.push(recorded);
      const { status = 200, json } = respond(recorded);
      res.writeHead(status, { "content-type": "application/json" });
      res.end(json === undefined ? "" : JSON.stringify(json));
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${port}`, requests, close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}

describe.each([
  { mode: "node", skip: false },
  { mode: "jq", skip: !hasJq },
])("paperclip skill scripts with $mode", ({ mode, skip }) => {
  let scratch = "";
  let binDir = "";

  beforeAll(async () => {
    scratch = await fs.mkdtemp(path.join(os.tmpdir(), "paperclip-skill-json-"));
    binDir = path.join(scratch, "bin");
    await fs.mkdir(binDir);
    if (mode !== "node") return;
    // A PATH with only what the helpers need, and no jq.
    for (const command of NEEDED) {
      const target = which(command);
      if (!target) continue;
      await fs.writeFile(path.join(binDir, command), `#!/bin/sh\nexec '${target}' "$@"\n`, { mode: 0o755 });
    }
  });

  afterAll(async () => {
    if (scratch) await fs.rm(scratch, { recursive: true, force: true });
  });

  function run(script: string, args: string[], options: { env?: Record<string, string>; input?: string; cwd?: string } = {}) {
    const wrapped = mode === "node"
      ? ["-c", 'export PATH="$(cd "$0" && pwd)"; exec "$BASH" "$@"', binDir, path.join(SCRIPTS, script), ...args]
      : [path.join(SCRIPTS, script), ...args];
    return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn("bash", wrapped, {
        cwd: options.cwd ?? scratch,
        env: { ...process.env, PAPERCLIP_API_KEY: "test-key", PAPERCLIP_RUN_ID: "run-1", ...options.env },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", chunk => { stdout += chunk; });
      child.stderr.on("data", chunk => { stderr += chunk; });
      child.stdin.end(options.input);
      child.on("error", reject);
      child.on("close", code => resolve({ code, stdout, stderr }));
    });
  }

  it.skipIf(skip)("updates an issue with a multiline comment", async () => {
    const api = await startApi(request => ({ json: { id: "issue-1", status: JSON.parse(request.body).status } }));
    try {
      const comment = "Done\n\n- Saved [report](/TST/issues/TST-1#document-report)\n- \"quotes\", `code`, $HOME and ünïcode";
      const result = await run("paperclip-issue-update.sh", ["--issue-id", "issue-1", "--status", "done"], {
        env: { PAPERCLIP_API_URL: api.baseUrl },
        input: comment,
      });
      expect(result.stderr).toBe("");
      expect(result.code).toBe(0);
      expect(JSON.parse(api.requests[0]!.body)).toEqual({ status: "done", comment });
    } finally {
      await api.close();
    }
  });

  it.skipIf(skip)("refuses an issue update whose echoed status differs", async () => {
    const api = await startApi(() => ({ json: { id: "issue-1", status: "in_progress" } }));
    try {
      const result = await run("paperclip-issue-update.sh", ["--issue-id", "issue-1", "--status", "done", "--comment", "x"], {
        env: { PAPERCLIP_API_URL: api.baseUrl },
      });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("echoed status in_progress");
    } finally {
      await api.close();
    }
  });

  it.skipIf(skip)("prints the upload settings in a dry run", async () => {
    await fs.writeFile(path.join(scratch, "notes.md"), "# notes\n");
    const result = await run("paperclip-upload-artifact.sh", ["notes.md", "--title", "My \"notes\"", "--no-primary", "--dry-run"], {
      env: { PAPERCLIP_TASK_ID: "issue-1", PAPERCLIP_COMPANY_ID: "company-1" },
    });
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      file: "notes.md",
      issueId: "issue-1",
      companyId: "company-1",
      title: "My \"notes\"",
      summary: "",
      contentType: "text/markdown",
      status: "ready_for_review",
      chatComment: null,
      createWorkProduct: true,
      isPrimary: false,
    });
  });

  it.skipIf(skip)("uploads a file, records the work product and binds the chat comment", async () => {
    const workspace = await fs.mkdtemp(path.join(scratch, "workspace-"));
    await fs.writeFile(path.join(workspace, "report.txt"), "hello report\n");
    const attachment = {
      id: "att-1", contentPath: "/api/attachments/att-1/content", byteSize: 13, originalFilename: "report.txt",
    };
    const api = await startApi(request => {
      if (request.method === "GET") return { json: [] };
      if (request.url.endsWith("/attachments")) return { status: 201, json: attachment };
      if (request.url.endsWith("/work-products")) return { status: 201, json: { id: "wp-1" } };
      return { status: 201, json: { id: "comment-1" } };
    });
    try {
      const result = await run("paperclip-upload-artifact.sh", ["report.txt", "--summary", "Weekly", "--chat-comment", "Here it is.", "--output", "json"], {
        cwd: workspace,
        env: { PAPERCLIP_API_URL: api.baseUrl, PAPERCLIP_TASK_ID: "issue-1", PAPERCLIP_COMPANY_ID: "company-1" },
      });
      expect(result.stderr).toBe("");
      expect(result.code).toBe(0);
      expect(api.requests.map(request => `${request.method} ${request.url}`)).toEqual([
        "GET /api/issues/issue-1/attachments",
        "POST /api/companies/company-1/issues/issue-1/attachments",
        "POST /api/issues/issue-1/work-products",
        "POST /api/issues/issue-1/comments",
      ]);
      expect(api.requests[1]!.body).toContain("hello report");
      expect(JSON.parse(api.requests[2]!.body)).toEqual({
        type: "artifact",
        provider: "paperclip",
        title: "report.txt",
        status: "ready_for_review",
        reviewState: "none",
        isPrimary: true,
        healthStatus: "unknown",
        summary: "Weekly",
        createdByRunId: "run-1",
        metadata: {
          attachmentId: "att-1",
          contentType: "text/plain",
          byteSize: 13,
          contentPath: attachment.contentPath,
          openPath: attachment.contentPath,
          downloadPath: `${attachment.contentPath}?download=1`,
          originalFilename: "report.txt",
        },
      });
      expect(JSON.parse(api.requests[3]!.body)).toEqual({ body: "Here it is.", attachmentIds: ["att-1"] });
      expect(JSON.parse(result.stdout)).toEqual({ attachment, workProduct: { id: "wp-1" }, chatComment: { id: "comment-1" } });
    } finally {
      await api.close();
    }
  });

  it.skipIf(skip)("uploads from a folder and under a name outside the Windows code page", async () => {
    const workspace = path.join(await fs.mkdtemp(path.join(scratch, "workspace-")), "отчёты 報告");
    await fs.mkdir(workspace);
    const name = "résumé 日本語 'draft'.txt";
    await fs.writeFile(path.join(workspace, name), "hello wörld\n");
    const api = await startApi(request => request.method === "GET" ? { json: [] }
      : { status: 201, json: { id: "att-1", contentPath: "/api/attachments/att-1/content", byteSize: 13, originalFilename: name } });
    try {
      const result = await run("paperclip-upload-artifact.sh", [name], {
        cwd: workspace,
        env: { PAPERCLIP_API_URL: api.baseUrl, PAPERCLIP_TASK_ID: "issue-1", PAPERCLIP_COMPANY_ID: "company-1" },
      });
      expect(result.stderr).toBe("");
      expect(result.code).toBe(0);
      const upload = api.requests[1]!.body;
      expect(upload).toContain(`name="file"; filename="${name}"`);
      expect(upload).toContain("Content-Type: text/plain");
      expect(upload).toContain("hello wörld\n");
      // Nothing with the key or the name in it stays behind.
      expect(await fs.readdir(path.join(workspace, ".paperclip", "artifact-helper"))).toEqual([]);
    } finally {
      await api.close();
    }
  });

  it.skipIf(skip)("reuses a matching attachment from the same run", async () => {
    const workspace = await fs.mkdtemp(path.join(scratch, "workspace-"));
    await fs.writeFile(path.join(workspace, "report.txt"), "same file\n");
    const sha256 = createHash("sha256").update("same file\n").digest("hex");
    const existing = {
      id: "att-9", contentPath: "/api/attachments/att-9/content", originatingRunId: "run-1",
      sha256: sha256.toUpperCase(), originalFilename: "report.txt", contentType: "text/plain",
    };
    const api = await startApi(request => (request.method === "GET"
      ? { json: [{ ...existing, id: "other", originatingRunId: "run-0" }, existing] }
      : { status: 201, json: { id: "wp-9" } }));
    try {
      const result = await run("paperclip-upload-artifact.sh", ["report.txt"], {
        cwd: workspace,
        env: { PAPERCLIP_API_URL: api.baseUrl, PAPERCLIP_TASK_ID: "issue-1", PAPERCLIP_COMPANY_ID: "company-1" },
      });
      expect(result.stderr).toBe("");
      expect(result.code).toBe(0);
      expect(result.stdout).toContain("Reused matching artifact from this run");
      expect(result.stdout).toContain("- Attachment ID: `att-9`");
      expect(result.stdout).toContain("- Work product ID: `wp-9`");
      expect(api.requests.map(request => request.method)).toEqual(["GET", "POST"]);
    } finally {
      await api.close();
    }
  });
});
