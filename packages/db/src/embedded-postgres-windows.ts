import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";

const require = createRequire(import.meta.url);
const run = promisify(execFile);
const system32 = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
const powershell = path.join(system32, "WindowsPowerShell", "v1.0", "powershell.exe");
const tasklist = path.join(system32, "tasklist.exe");

/** A program of the bundled PostgreSQL. It comes with a dependency of embedded-postgres, so look from there. */
export function bundledPostgresBinary(name: string): string {
  const packages = path.dirname(path.dirname(path.dirname(require.resolve("embedded-postgres"))));
  return path.join(packages, "@embedded-postgres", "windows-x64", "native", "bin", name);
}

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
    const row = execFileSync(tasklist, ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true });
    return /^"postgres\.exe"/im.test(row);
  } catch {
    return true;
  }
}

/** Seconds since 1970, or null when Windows does not say. */
function processStartedAt(pid: number): number | null {
  try {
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

/**
 * Ends the processes of the bundled PostgreSQL whose PostgreSQL has gone, and returns how many there were.
 *
 * On Windows PostgreSQL creates each of its processes suspended and lets it run a moment later. When PostgreSQL is ended
 * by force in between, that process never runs and never ends. It holds the port and the memory of the cluster, and every
 * start fails with "pre-existing shared memory block is still in use" until the computer restarts.
 */
export async function endAbandonedPostgresProcesses(platform: NodeJS.Platform = process.platform): Promise<number> {
  if (platform !== "win32") return 0;
  try {
    const { stdout } = await run(powershell, ["-NoProfile", "-NonInteractive", "-Command", `
      $all = @(Get-CimInstance Win32_Process -Filter 'Name = ''postgres.exe''')
      $abandoned = @($all | Where-Object {
        $child = $_
        $child.CommandLine -like '*@embedded-postgres*--forkchild*' -and
          -not ($all | Where-Object { $_.ProcessId -eq $child.ParentProcessId -and $_.CreationDate -le $child.CreationDate })
      } | ForEach-Object ProcessId)
      if ($abandoned) {
        Stop-Process -Id $abandoned -Force -ErrorAction SilentlyContinue
        Wait-Process -Id $abandoned -Timeout 5 -ErrorAction SilentlyContinue
      }
      $abandoned.Count
    `], { windowsHide: true, timeout: 30_000 });
    return Number(stdout) || 0;
  } catch {
    return 0;
  }
}

const askToStop = (dataDir: string) =>
  run(bundledPostgresBinary("pg_ctl.exe"), ["stop", "-D", dataDir, "-m", "fast", "-w", "-t", "10"], { windowsHide: true });

/** The process id of the server that started a PostgreSQL: 0 when that server has ended, null when Windows does not say. */
async function serverOf(pid: number): Promise<number | null> {
  try {
    const { stdout } = await run(powershell, ["-NoProfile", "-NonInteractive", "-Command", `
      $postgres = Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}'
      $server = Get-CimInstance Win32_Process -Filter "ProcessId = $($postgres.ParentProcessId)"
      if ($server -and $server.CreationDate -le $postgres.CreationDate) { $server.ProcessId } elseif ($postgres) { 0 }
    `], { windowsHide: true, timeout: 30_000 });
    return /^\d+$/.test(stdout.trim()) ? Number(stdout) : null;
  } catch {
    return null;
  }
}

/**
 * Throws when a server that is still running started this PostgreSQL. Two servers on the same data both start its agents,
 * and the one that started PostgreSQL stops it for the other one, too.
 */
export async function refuseSharedPostgres(pid: number, platform: NodeJS.Platform = process.platform): Promise<void> {
  const server = platform === "win32" ? await serverOf(pid) : null;
  if (server) throw new Error(`Another server is running on the same data (process ${server}). Close it, then try again.`);
}

/**
 * Stops the PostgreSQL with this process id when the server that started it has ended, and returns whether it did.
 *
 * A program that ends only the server's own process leaves its PostgreSQL running. A new server could use that one, but
 * would not watch it, and it would go on for ever after the new server has stopped.
 */
export async function stopPostgresLeftRunning(pid: number, dataDir: string, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  if (platform !== "win32" || (await serverOf(pid)) !== 0) return false;
  try {
    await askToStop(dataDir);
    return true;
  } catch {
    return false;
  }
}

type Cluster = { start(): Promise<void>; stop(): Promise<void> };

/**
 * What embedded-postgres leaves undone on Windows.
 *
 * Start: when an abandoned process holds the memory of the cluster, end that process and start again.
 *
 * Stop: embedded-postgres uses `taskkill /f`. PostgreSQL then recovers from a crash at every start, and postmaster.pid
 * stays behind with a process id that soon belongs to another program. Ask PostgreSQL to stop instead.
 */
export function adaptToWindows<T extends Cluster>(cluster: T, dataDir: string, platform: NodeJS.Platform = process.platform): T {
  if (platform !== "win32") return cluster;
  const start = cluster.start.bind(cluster);
  const forceStop = cluster.stop.bind(cluster);
  cluster.start = async () => {
    try {
      await start();
    } catch (error) {
      if ((await endAbandonedPostgresProcesses()) === 0) throw error;
      await start();
    }
  };
  cluster.stop = async () => {
    try {
      await askToStop(dataDir);
    } catch {
      // The forced stop waits for an exit event, which never comes once the process has gone.
      const child = (cluster as { process?: { exitCode: number | null } }).process;
      if (child?.exitCode === null) await forceStop();
    }
  };
  return cluster;
}
