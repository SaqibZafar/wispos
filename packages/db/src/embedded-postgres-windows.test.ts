import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  adaptToWindows,
  bundledPostgresBinary,
  endAbandonedPostgresProcesses,
  isPostgresProcessRunning,
  readRunningPostmasterPid,
  refuseSharedPostgres,
  stopPostgresLeftRunning,
} from "./embedded-postgres-windows.js";

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
});

const newFolder = () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), "wispos-pg-"));
  folders.push(folder);
  return folder;
};

const newCluster = async (databaseDir: string, onLog: (message: string) => void = () => {}) =>
  adaptToWindows(
    new EmbeddedPostgres({
      databaseDir,
      user: "paperclip",
      password: "paperclip",
      port: await freePort(),
      persistent: true,
      initdbFlags: ["--encoding=UTF8", "--locale=C", "--lc-messages=C"],
      onLog: (message) => onLog(String(message)),
      onError: () => {},
    }),
    databaseDir,
  );

/**
 * What a PostgreSQL leaves behind when it is ended while it creates a process: one that is suspended and holds the shared
 * memory of the cluster. Returns its process id, which PowerShell hands over as its exit code.
 */
function abandonPostgresProcess(databaseDir: string): number | null {
  const script = `
    Add-Type -TypeDefinition @'
      using System; using System.Runtime.InteropServices; using System.Text;
      public static class Windows {
        [StructLayout(LayoutKind.Sequential)] public struct Security { public int Size; public IntPtr Descriptor; public bool Inherit; }
        [StructLayout(LayoutKind.Sequential)] public struct Startup {
          public int Size; public IntPtr Reserved, Desktop, Title; public int X, Y, Width, Height, Columns, Rows, Fill, Flags;
          public short Show, Reserved2Size; public IntPtr Reserved2, Input, Output, Error;
        }
        [StructLayout(LayoutKind.Sequential)] public struct Created { public IntPtr Process, Thread; public int ProcessId, ThreadId; }
        [DllImport("kernel32", CharSet = CharSet.Unicode)]
        static extern IntPtr CreateFileMappingW(IntPtr file, ref Security security, int protect, int high, int low, string name);
        [DllImport("kernel32", CharSet = CharSet.Unicode)]
        static extern bool CreateProcessW(string program, StringBuilder command, IntPtr process, IntPtr thread, bool inherit, int flags, IntPtr environment, string folder, ref Startup startup, out Created created);
        public static int Abandon(string memory, string command) {
          var security = new Security { Size = Marshal.SizeOf(typeof(Security)), Inherit = true };
          CreateFileMappingW(new IntPtr(-1), ref security, 4, 0, 4096, memory);
          var startup = new Startup { Size = Marshal.SizeOf(typeof(Startup)) };
          Created created;
          return CreateProcessW(null, new StringBuilder(command), IntPtr.Zero, IntPtr.Zero, true, 4, IntPtr.Zero, null, ref startup, out created) ? created.ProcessId : 0;
        }
      }
'@
    exit [Windows]::Abandon($env:TEST_MEMORY, $env:TEST_COMMAND)`;
  return spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...process.env,
      TEST_MEMORY: `Global/PostgreSQL:${databaseDir.replaceAll("\\", "/")}`,
      TEST_COMMAND: `"${bundledPostgresBinary("postgres.exe")}" --forkchild="io_worker" 1`,
    },
  }).status;
}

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

describe("endAbandonedPostgresProcesses", () => {
  it("has nothing to do on other systems", async () => {
    expect(await endAbandonedPostgresProcesses("linux")).toBe(0);
  });

  it.runIf(process.platform === "win32")("leaves the processes of a running PostgreSQL alone", async () => {
    const cluster = await newCluster(newFolder());
    await cluster.initialise();
    await cluster.start();
    // PostgreSQL drops its connections when one of its processes ends.
    const client = cluster.getPgClient("postgres", "127.0.0.1");
    await client.connect();
    await endAbandonedPostgresProcesses();
    expect((await client.query("select 1 as one")).rows).toEqual([{ one: 1 }]);
    await client.end();
    await cluster.stop();
  }, 60_000);
});

describe("refuseSharedPostgres", () => {
  it("does not know the server on other systems", async () => {
    await refuseSharedPostgres(process.pid, "linux");
  });

  it.runIf(process.platform === "win32")("names the running server that started a PostgreSQL", async () => {
    const folder = newFolder();
    const cluster = await newCluster(folder);
    await cluster.initialise();
    await cluster.start();
    const running = readRunningPostmasterPid(path.join(folder, "postmaster.pid"))!;
    await expect(refuseSharedPostgres(running)).rejects.toThrow(`process ${process.pid}`);
    expect(isPostgresProcessRunning(running)).toBe(true);
    await cluster.stop();
  }, 60_000);
});

describe("stopPostgresLeftRunning", () => {
  it("leaves other systems to the server", async () => {
    expect(await stopPostgresLeftRunning(process.pid, "/data", "linux")).toBe(false);
  });

  it.runIf(process.platform === "win32")("stops a PostgreSQL whose server has ended, and no other", async () => {
    const folder = newFolder();
    const cluster = await newCluster(folder);
    await cluster.initialise();
    await cluster.start();
    const lockFile = path.join(folder, "postmaster.pid");
    expect(await stopPostgresLeftRunning(readRunningPostmasterPid(lockFile)!, folder)).toBe(false);
    expect(readRunningPostmasterPid(lockFile)).not.toBeNull();
    await cluster.stop();

    // A program that starts PostgreSQL and ends at once, as when somebody ends only the server's own process. PostgreSQL
    // stays in its hidden console: without one, Windows shows a console window for each process that PostgreSQL creates.
    const start = `start "" /b "${bundledPostgresBinary("postgres.exe")}" -D "${folder}" -p ${await freePort()}`;
    spawnSync("cmd.exe", ["/d", "/s", "/c", `"${start}"`], { windowsHide: true, windowsVerbatimArguments: true, stdio: "ignore" });
    await vi.waitFor(() => expect(readFileSync(lockFile, "utf8")).toContain("ready"), 20_000);
    const left = readRunningPostmasterPid(lockFile)!;
    await refuseSharedPostgres(left);
    expect(await stopPostgresLeftRunning(left, folder)).toBe(true);
    expect(isPostgresProcessRunning(left)).toBe(false);
    expect(existsSync(lockFile)).toBe(false);
  }, 60_000);
});

describe("adaptToWindows", () => {
  it("leaves other systems to embedded-postgres", async () => {
    const cluster = { start: vi.fn(async () => {}), stop: vi.fn(async () => {}) };
    expect(adaptToWindows({ ...cluster }, "/data", "linux")).toEqual(cluster);
  });

  it.runIf(process.platform === "win32")("starts PostgreSQL again after it was ended by force", async () => {
    const folder = newFolder();
    const messages: string[] = [];
    const cluster = await newCluster(folder, (message) => messages.push(message));
    await cluster.initialise();
    const abandoned = abandonPostgresProcess(folder)!;
    expect(isPostgresProcessRunning(abandoned)).toBe(true);

    await cluster.start();

    expect(messages.join("\n")).toContain("pre-existing shared memory block is still in use");
    expect(isPostgresProcessRunning(abandoned)).toBe(false);
    await cluster.stop();
  }, 60_000);

  it.runIf(process.platform === "win32")("reports a start that fails for another reason", async () => {
    const start = vi.fn(async () => { throw new Error("no such cluster"); });
    await expect(adaptToWindows({ start, stop: async () => {} }, newFolder()).start()).rejects.toThrow("no such cluster");
  }, 60_000);

  it.runIf(process.platform === "win32")("falls back to the forced stop when PostgreSQL cannot be asked", async () => {
    const stop = vi.fn(async () => {});
    await adaptToWindows({ start: async () => {}, stop, process: { exitCode: null } }, newFolder()).stop();
    expect(stop).toHaveBeenCalledOnce();
  });

  it.runIf(process.platform === "win32")("shuts PostgreSQL down completely, so no lock file is left behind", async () => {
    const folder = newFolder();
    const messages: string[] = [];
    const cluster = await newCluster(folder, (message) => messages.push(message));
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
