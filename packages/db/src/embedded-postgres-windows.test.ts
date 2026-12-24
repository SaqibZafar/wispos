import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isPostgresProcessRunning, readRunningPostmasterPid, stopInOrderOnWindows } from "./embedded-postgres-windows.js";

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

describe("isPostgresProcessRunning", () => {
  it.runIf(process.platform === "win32")("ignores a process id that now belongs to another program", () => {
    expect(isPostgresProcessRunning(process.pid)).toBe(false);
  });

  it("trusts a living process id on other systems", () => {
    expect(isPostgresProcessRunning(process.pid, "linux")).toBe(true);
  });

  it("reports an ended process as not running", () => {
    expect(isPostgresProcessRunning(2 ** 30)).toBe(false);
  });
});

describe("stopInOrderOnWindows", () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  });

  it("leaves other systems to embedded-postgres", async () => {
    const stop = vi.fn(async () => {});
    const cluster = { stop };
    expect(stopInOrderOnWindows(cluster, "/data", "linux").stop).toBe(stop);
  });

  it.runIf(process.platform === "win32")("falls back to the forced stop when PostgreSQL cannot be asked", async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "wispos-pg-"));
    folders.push(folder);
    const stop = vi.fn(async () => {});
    await stopInOrderOnWindows({ stop, process: { exitCode: null } }, folder).stop();
    expect(stop).toHaveBeenCalledOnce();
  });

  it.runIf(process.platform === "win32")("shuts PostgreSQL down completely, so no lock file is left behind", async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "wispos-pg-"));
    folders.push(folder);
    const messages: string[] = [];
    const cluster = stopInOrderOnWindows(
      new EmbeddedPostgres({
        databaseDir: folder,
        user: "paperclip",
        password: "paperclip",
        port: await freePort(),
        persistent: true,
        initdbFlags: ["--encoding=UTF8", "--locale=C", "--lc-messages=C"],
        onLog: (message) => messages.push(String(message)),
        onError: () => {},
      }),
      folder,
    );
    await cluster.initialise();
    await cluster.start();
    const lockFile = path.join(folder, "postmaster.pid");
    expect(existsSync(lockFile)).toBe(true);
    const pid = readRunningPostmasterPid(lockFile);
    expect(isPostgresProcessRunning(pid!)).toBe(true);
    // A lock file left by an earlier PostgreSQL whose process id this one was given later.
    const lines = readFileSync(lockFile, "utf8").split("\n");
    const staleFile = path.join(folder, "stale.pid");
    writeFileSync(staleFile, [lines[0], lines[1], String(Number(lines[2]) - 3600), ...lines.slice(3)].join("\n"));
    expect(readRunningPostmasterPid(staleFile)).toBeNull();

    await cluster.stop();

    expect(existsSync(path.join(folder, "postmaster.pid"))).toBe(false);
    expect(messages.join("\n")).toContain("database system is shut down");
  }, 60_000);
});
