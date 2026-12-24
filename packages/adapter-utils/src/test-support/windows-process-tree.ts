import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { killWindowsProcessTree } from "../windows-process.js";

export function windowsPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function waitForWindowsPidExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!windowsPidAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return !windowsPidAlive(pid);
}

/**
 * Writes a cmd.exe -> node -> node chain: the shape of an npm shim starting an
 * agent bridge that starts the provider CLI. The grandchild prints its pid.
 */
export async function writeWindowsProcessTreeScript(): Promise<{ dir: string; script: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wsp-tree-"));
  const grandchild = path.join(dir, "grandchild.js");
  const child = path.join(dir, "child.js");
  await fs.writeFile(grandchild, "process.stdout.write(`grandchild ${process.pid}\\n`); setInterval(() => {}, 1000);\n");
  await fs.writeFile(child, [
    "const { spawn } = require('node:child_process');",
    `spawn(process.execPath, [${JSON.stringify(grandchild)}], { stdio: 'inherit' });`,
    "setInterval(() => {}, 1000);",
  ].join("\n"));
  const script = path.join(dir, "tree.cmd");
  await fs.writeFile(script, `@echo off\r\n"${process.execPath}" "${child}"\r\n`);
  return { dir, script };
}

export function readGrandchildPid(child: ChildProcess): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    let output = "";
    child.stdout!.on("data", (chunk) => {
      output += String(chunk);
      const match = /grandchild (\d+)/.exec(output);
      if (match) resolve(Number(match[1]));
    });
    child.once("error", reject);
  });
}

/** Starts the chain and returns the cmd.exe wrapper and the grandchild pid. */
export async function startWindowsProcessTree() {
  const { dir, script } = await writeWindowsProcessTreeScript();
  const wrapper = spawn(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cmd.exe"), ["/d", "/s", "/c", `"${script}"`], {
    stdio: ["ignore", "pipe", "ignore"],
    windowsVerbatimArguments: true,
  });
  const grandchildPid = await readGrandchildPid(wrapper);
  const cleanup = async () => {
    if (windowsPidAlive(grandchildPid)) process.kill(grandchildPid);
    if (wrapper.exitCode === null && wrapper.signalCode === null) await killWindowsProcessTree(wrapper.pid!);
    await fs.rm(dir, { recursive: true, force: true });
  };
  return { wrapper, grandchildPid, cleanup };
}
