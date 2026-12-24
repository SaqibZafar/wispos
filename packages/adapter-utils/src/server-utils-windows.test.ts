import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { promisify } from "node:util";
import { ensurePaperclipSkillSymlink, runChildProcess, signalRunningProcess } from "./server-utils.js";
import {
  readGrandchildPid,
  waitForWindowsPidExit,
  writeWindowsProcessTreeScript,
} from "./test-support/windows-process-tree.js";
import { WINDOWS_MAX_WORKING_FOLDER_LENGTH } from "./windows-process.js";

const execFileAsync = promisify(execFile);
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function tempDir(name: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), name));
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

const noLog = async () => {};
const ARGUMENTS = [
  "plain",
  "two words",
  'say "hi"',
  "a&b",
  "a|b",
  "x^y",
  "%PATH%",
  "100%",
  "!bang!",
  "(paren)",
  "",
  "ünïcødé ✓",
  "trailing\\",
  "C:\\Program Files\\x",
  "<in>out",
  '{"a":"b&c|d","p":"%PATH%"}',
  'shell_environment_policy.include_only=["PROGRAMFILES(X86)","PATH"]',
];

describe.skipIf(process.platform !== "win32")("runChildProcess on Windows", () => {
  it.each([
    ["an npm shim", true],
    ["a plain .cmd file", false],
  ])("passes every argument to %s unchanged", async (_label, shim) => {
    const root = await tempDir("wsp cmd (ü) ");
    const printer = path.join(root, "print args.js");
    await fs.writeFile(printer, "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n");
    const binDir = shim ? path.join(root, "node_modules", ".bin") : root;
    await fs.mkdir(binDir, { recursive: true });
    const script = path.join(binDir, "print-args.cmd");
    // cmd.exe reads a script in the console code page, so name the folder the
    // way npm shims do, through %~dp0, instead of writing it into the file.
    const printerFromScript = shim ? "%~dp0..\\..\\print args.js" : "%~dp0print args.js";
    await fs.writeFile(script, `@"${process.execPath}" "${printerFromScript}" %*\r\n`);

    const result = await runChildProcess(`cmd-args-${shim}`, script, ARGUMENTS, {
      cwd: root,
      env: {},
      timeoutSec: 30,
      graceSec: 1,
      onLog: noLog,
    });

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(ARGUMENTS);
  });

  // The two shapes `npm install -g` and `pnpm add -g` write into a folder on PATH.
  it.each([
    ["npm", (node: string) => `@ECHO off\r\nSETLOCAL\r\nSET "_prog=${node}"\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "${node}" "%~dp0print.js" %*\r\n`],
    ["pnpm", (node: string) => `@SETLOCAL\r\n@IF EXIST "%~dp0\\none.exe" (\r\n  "%~dp0\\none.exe" "%~dp0print.js" %*\r\n) ELSE (\r\n  "${node}" "%~dp0print.js" %*\r\n)\r\n`],
  ])("passes every argument to a globally installed %s shim unchanged", async (_label, shim) => {
    const root = await tempDir("wsp-global-");
    await fs.writeFile(path.join(root, "print.js"), "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n");
    const script = path.join(root, "codex.cmd");
    await fs.writeFile(script, shim(process.execPath));
    const result = await runChildProcess("cmd-global-args", script, ARGUMENTS, { cwd: root, env: {}, timeoutSec: 30, graceSec: 1, onLog: noLog });
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(ARGUMENTS);
  });

  it("fails a run whose working folder is too long instead of crashing the process", async () => {
    const root = await tempDir("wsp-long-");
    let cwd = root;
    while (cwd.length <= WINDOWS_MAX_WORKING_FOLDER_LENGTH) cwd = path.join(cwd, "abcdefghijklmnopqrstuvwxyz");
    await fs.mkdir(`\\\\?\\${cwd}`, { recursive: true });
    const uncaught: unknown[] = [];
    const record = (error: unknown) => uncaught.push(error);
    process.on("uncaughtException", record);
    cleanups.push(async () => { process.off("uncaughtException", record); });

    await expect(runChildProcess("long-cwd", process.execPath, ["-e", "0"], {
      cwd,
      env: {},
      timeoutSec: 30,
      graceSec: 1,
      stdin: "input",
      onLog: noLog,
    })).rejects.toThrow(`longer than ${WINDOWS_MAX_WORKING_FOLDER_LENGTH} characters`);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(uncaught).toEqual([]);
  });

  it("ends the programs a .cmd wrapper started when the run times out", async () => {
    const { dir, script } = await writeWindowsProcessTreeScript();
    cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
    let grandchildPid = 0;
    const result = await runChildProcess("cmd-tree-timeout", script, [], {
      cwd: dir,
      env: {},
      timeoutSec: 2,
      graceSec: 1,
      onLog: async (_stream, chunk) => {
        const match = /grandchild (\d+)/.exec(chunk);
        if (match) grandchildPid = Number(match[1]);
      },
    });
    expect(result.timedOut).toBe(true);
    expect(grandchildPid).toBeGreaterThan(0);
    expect(await waitForWindowsPidExit(grandchildPid, 5_000)).toBe(true);
  }, 30_000);

  it("signalRunningProcess ends the whole tree on a soft stop", async () => {
    const { dir, script } = await writeWindowsProcessTreeScript();
    cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
    const child = spawn(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cmd.exe"), ["/d", "/s", "/c", `"${script}"`], {
      stdio: ["ignore", "pipe", "ignore"],
      windowsVerbatimArguments: true,
    });
    const grandchildPid = await readGrandchildPid(child);
    cleanups.push(async () => { try { process.kill(grandchildPid); } catch { /* gone */ } });
    const closed = new Promise((resolve) => child.once("close", resolve));
    signalRunningProcess({ child, processGroupId: null }, "SIGTERM", "win32");
    await closed;
    expect(await waitForWindowsPidExit(grandchildPid, 5_000)).toBe(true);
  }, 30_000);
});

describe.skipIf(process.platform !== "win32")("skill links on Windows", () => {
  it("links a skill folder as a junction, which needs no symlink permission", async () => {
    const root = await tempDir("wsp-skill-link-");
    const source = path.join(root, "skills", "paperclip");
    const target = path.join(root, "home", "paperclip");
    await fs.mkdir(source, { recursive: true });
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(path.join(source, "SKILL.md"), "# skill\n");

    expect(await ensurePaperclipSkillSymlink(source, target)).toBe("created");

    const { stdout } = await execFileAsync(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cmd.exe"), ["/d", "/c", "dir", "/AL", path.dirname(target)]);
    expect(stdout).toMatch(/<JUNCTION>\s+paperclip/);
    expect(await fs.readFile(path.join(target, "SKILL.md"), "utf8")).toBe("# skill\n");
    expect(await ensurePaperclipSkillSymlink(source, target)).toBe("skipped");
  });
});
