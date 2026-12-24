import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { writeAgentShims, withPathFirst } = require("../src/agent-shims.js");
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const cliVersion = JSON.parse(fs.readFileSync(path.join(repoRoot, "cli", "package.json"), "utf8")).version;
const gitBash = path.join(process.env.ProgramFiles || "C:\\Program Files", "Git", "bin", "bash.exe");

test("withPathFirst reuses the existing Path key", () => {
  const env = withPathFirst({ Path: "C:\\one", OTHER: "x" }, "C:\\shims");
  assert.deepEqual(Object.keys(env).sort(), ["OTHER", "Path"]);
  assert.equal(env.Path, `C:\\shims${path.delimiter}C:\\one`);
  assert.equal(withPathFirst({}, "C:\\shims").PATH, "C:\\shims");
});

test("the shims run this checkout's CLI from cmd, PowerShell and Git Bash", { skip: process.platform !== "win32", timeout: 120_000 }, async t => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "wispos shims "));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  // A checkout whose path needs quoting in every shell.
  const root = path.join(scratch, "wisp os 100%");
  fs.mkdirSync(root);
  fs.symlinkSync(path.join(repoRoot, "cli"), path.join(root, "cli"), "junction");
  const binDir = path.join(scratch, "bin dir");
  writeAgentShims(binDir, root, process.execPath);

  const env = withPathFirst({ ...process.env, PAPERCLIP_HOME: path.join(scratch, "home") }, binDir);
  const run = (file, args) => execFileSync(file, args, { env, encoding: "utf8", windowsHide: true }).trim();

  await t.test("cmd.exe", () => assert.equal(run("cmd.exe", ["/d", "/c", "paperclipai --version"]), cliVersion));
  await t.test("PowerShell", () =>
    assert.equal(run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "paperclipai --version"]), cliVersion));
  await t.test("Git Bash", { skip: !fs.existsSync(gitBash) && "Git Bash not installed" }, () =>
    assert.equal(run(gitBash, ["-c", "paperclipai --version"]), cliVersion));
});
