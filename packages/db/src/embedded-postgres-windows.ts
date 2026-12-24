import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";

const require = createRequire(import.meta.url);
const run = promisify(execFile);

/**
 * Whether the process id in postmaster.pid is a running PostgreSQL. Windows gives ended process ids to other programs
 * within minutes, so there a living id counts only when the program is postgres.exe.
 */
export function isPostgresProcessRunning(pid: number, platform: NodeJS.Platform = process.platform): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  if (platform !== "win32") return true;
  try {
    const tasklist = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tasklist.exe");
    const row = execFileSync(tasklist, ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true });
    return /^"postgres\.exe"/im.test(row);
  } catch {
    return true;
  }
}

/** Seconds since 1970, or null when Windows does not say. */
function processStartedAt(pid: number): number | null {
  try {
    const powershell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const output = execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-Command",
      `([DateTimeOffset](Get-Process -Id ${pid} -ErrorAction Stop).StartTime).ToUnixTimeSeconds()`,
    ], { encoding: "utf8", windowsHide: true, timeout: 15_000, stdio: ["ignore", "pipe", "ignore"] });
    return /^\d+$/.test(output.trim()) ? Number(output) : null;
  } catch {
    return null;
  }
}

/**
 * The process id in postmaster.pid, or null when that PostgreSQL is gone. On Windows the id can have gone to another
 * postgres.exe since; that one started after the time PostgreSQL wrote on the third line.
 */
export function readRunningPostmasterPid(postmasterPidFile: string): number | null {
  try {
    const lines = readFileSync(postmasterPidFile, "utf8").split("\n");
    const pid = Number(lines[0]?.trim());
    if (!Number.isInteger(pid) || pid <= 0 || !isPostgresProcessRunning(pid)) return null;
    const recorded = Number(lines[2]?.trim());
    if (process.platform !== "win32" || !Number.isInteger(recorded) || recorded <= 0) return pid;
    const started = processStartedAt(pid);
    return started !== null && started > recorded + 5 ? null : pid;
  } catch {
    return null;
  }
}

type StoppableCluster = { stop(): Promise<void> };

/**
 * embedded-postgres stops a cluster on Windows with `taskkill /f`. PostgreSQL then recovers from a crash at every start,
 * and postmaster.pid stays behind with a process id that soon belongs to another program. Ask PostgreSQL to stop instead.
 */
export function stopInOrderOnWindows<T extends StoppableCluster>(
  cluster: T,
  dataDir: string,
  platform: NodeJS.Platform = process.platform,
): T {
  if (platform !== "win32") return cluster;
  const forceStop = cluster.stop.bind(cluster);
  cluster.stop = async () => {
    try {
      // The binaries come with a dependency of embedded-postgres, so look from there.
      const packages = path.dirname(path.dirname(path.dirname(require.resolve("embedded-postgres"))));
      const pgCtl = path.join(packages, "@embedded-postgres", "windows-x64", "native", "bin", "pg_ctl.exe");
      await run(pgCtl, ["stop", "-D", dataDir, "-m", "fast", "-w", "-t", "10"], { windowsHide: true });
    } catch {
      // The forced stop waits for an exit event, which never comes once the process has gone.
      const child = (cluster as { process?: { exitCode: number | null } }).process;
      if (child?.exitCode === null) await forceStop();
    }
  };
  return cluster;
}
