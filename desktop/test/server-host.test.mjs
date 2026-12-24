// Starts server-host.mjs the way the app does (system Node, tsx, cwd <root>/server)
// with a stand-in server entry that records what the real server would see.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const hostScript = path.join(here, "..", "src", "server-host.mjs");
const JWT = "PAPERCLIP_AGENT_JWT_SECRET";
const TOOL = "PAPERCLIP_TOOL_ACTION_SIGNING_SECRET";

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wispos host test "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeEntry(dir) {
  const entry = path.join(dir, "fake-server.mjs");
  const paths = JSON.stringify(path.join(root, "server", "src", "paths.ts"));
  fs.writeFileSync(entry, `
import fs from "node:fs";
import { pathToFileURL } from "node:url";
export async function startServer() {
  const { resolvePaperclipEnvPath } = await import(pathToFileURL(${paths}).href);
  fs.writeFileSync(process.env.WISPOS_TEST_OUT, JSON.stringify({
    envPath: resolvePaperclipEnvPath(),
    jwt: process.env.${JWT},
    tool: process.env.${TOOL},
  }));
  return { listenPort: 4321, shutdown: async () => {} };
}
`);
  return entry;
}

function baseEnv(dir) {
  const env = { ...process.env, USERPROFILE: dir, HOME: dir, WISPOS_TEST_OUT: path.join(dir, "seen.json") };
  for (const key of ["PAPERCLIP_HOME", "PAPERCLIP_INSTANCE_ID", "PAPERCLIP_CONFIG", JWT, TOOL]) delete env[key];
  return env;
}

function runHost(dir, env, extraArgs = []) {
  return new Promise((resolve, reject) => {
    const child = fork(hostScript, [writeEntry(dir), root, ...extraArgs], {
      cwd: path.join(root, "server"),
      execArgv: ["--import", "tsx"],
      env,
      silent: true,
    });
    let stderr = "";
    child.stdout.on("data", () => {});
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("message", message => {
      if (message?.type === "ready") child.send({ type: "shutdown" });
    });
    child.on("error", reject);
    child.on("exit", code => {
      const outFile = env.WISPOS_TEST_OUT;
      resolve({ code, stderr, seen: fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, "utf8")) : null });
    });
  });
}

function envFileValues(file) {
  return Object.fromEntries(
    fs.readFileSync(file, "utf8").split(/\r?\n/).filter(line => /^[A-Z0-9_]+=/.test(line)).map(line => {
      const at = line.indexOf("=");
      return [line.slice(0, at), line.slice(at + 1).replace(/^"|"$/g, "")];
    }),
  );
}

function assertSecretsSaved(result, envFile) {
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.seen.envPath, envFile, "the CLI and the server must use the same .env");
  const saved = envFileValues(envFile);
  assert.match(result.seen.jwt, /^[0-9a-f]{64}$/);
  assert.match(result.seen.tool, /^[0-9a-f]{64}$/);
  assert.equal(saved[JWT], result.seen.jwt);
  assert.equal(saved[TOOL], result.seen.tool);
  assert.ok(!result.stderr.includes(result.seen.jwt) && !result.stderr.includes(result.seen.tool), "secrets must never be logged");
}

test("creates both agent secrets in the default instance .env", { timeout: 60_000 }, async t => {
  const dir = scratch(t);
  const result = await runHost(dir, baseEnv(dir));
  assertSecretsSaved(result, path.join(dir, ".paperclip", "instances", "default", ".env"));
});

test("follows PAPERCLIP_HOME and PAPERCLIP_INSTANCE_ID", { timeout: 60_000 }, async t => {
  const dir = scratch(t);
  const env = { ...baseEnv(dir), PAPERCLIP_HOME: path.join(dir, "home dir"), PAPERCLIP_INSTANCE_ID: "desk" };
  const result = await runHost(dir, env);
  assertSecretsSaved(result, path.join(dir, "home dir", "instances", "desk", ".env"));
});

test("follows PAPERCLIP_CONFIG", { timeout: 60_000 }, async t => {
  const dir = scratch(t);
  const env = { ...baseEnv(dir), PAPERCLIP_CONFIG: path.join(dir, "cfg", "config.json") };
  const result = await runHost(dir, env);
  assertSecretsSaved(result, path.join(dir, "cfg", ".env"));
});

test("keeps an existing secret and the rest of the file", { timeout: 60_000 }, async t => {
  const dir = scratch(t);
  const envFile = path.join(dir, ".paperclip", "instances", "default", ".env");
  fs.mkdirSync(path.dirname(envFile), { recursive: true });
  const existing = "a".repeat(64);
  fs.writeFileSync(envFile, `# my notes\nOTHER_SETTING=keep me\n${JWT}=${existing}\n`);
  const result = await runHost(dir, baseEnv(dir));
  assertSecretsSaved(result, envFile);
  assert.equal(result.seen.jwt, existing);
  const contents = fs.readFileSync(envFile, "utf8");
  assert.match(contents, /^# my notes$/m);
  assert.match(contents, /^OTHER_SETTING=keep me$/m);
});

test("a secret from the environment wins over the file", { timeout: 60_000 }, async t => {
  const dir = scratch(t);
  const envFile = path.join(dir, ".paperclip", "instances", "default", ".env");
  fs.mkdirSync(path.dirname(envFile), { recursive: true });
  fs.writeFileSync(envFile, `${JWT}=${"b".repeat(64)}\n`);
  const result = await runHost(dir, { ...baseEnv(dir), [JWT]: "from-the-environment" });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.seen.jwt, "from-the-environment");
  assert.equal(envFileValues(envFile)[JWT], "b".repeat(64));
});

test("starts with in-memory secrets when the .env cannot be written", { timeout: 60_000 }, async t => {
  const dir = scratch(t);
  fs.writeFileSync(path.join(dir, "not-a-folder"), "");
  const env = { ...baseEnv(dir), PAPERCLIP_CONFIG: path.join(dir, "not-a-folder", "config.json") };
  const result = await runHost(dir, env);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.seen.jwt, /^[0-9a-f]{64}$/);
  assert.match(result.seen.tool, /^[0-9a-f]{64}$/);
  assert.match(result.stderr, /could not save PAPERCLIP_AGENT_JWT_SECRET/);
  assert.ok(!result.stderr.includes(result.seen.jwt) && !result.stderr.includes(result.seen.tool), "secrets must never be logged");
});

/** A stand-in server that takes a while to start; `leave` is what the app does meanwhile. Returns what the server wrote down. */
async function leaveWhileStarting(t, leave) {
  const dir = scratch(t);
  const entry = path.join(dir, "slow-server.mjs");
  const log = path.join(dir, "log.txt");
  fs.writeFileSync(entry, `
import fs from "node:fs";
export async function startServer() {
  setInterval(() => {}, 1000); // a real server holds the process open
  fs.appendFileSync(${JSON.stringify(log)}, "started ");
  process.send("starting", () => {});
  await new Promise(resolve => setTimeout(resolve, 500));
  // As embedded-postgres does through its exit hook: Node hands it what nobody has taken yet.
  process.on("message", () => {});
  await new Promise(resolve => setTimeout(resolve, 1000));
  return { listenPort: 4321, shutdown: async () => fs.appendFileSync(${JSON.stringify(log)}, "stopped") };
}
`);
  const child = fork(hostScript, [entry, root], { cwd: path.join(root, "server"), execArgv: ["--import", "tsx"], env: baseEnv(dir), silent: true });
  t.after(() => child.kill());
  child.stdout.resume();
  child.stderr.resume();
  leave(child);
  const ended = await Promise.race([
    new Promise(resolve => child.on("exit", () => resolve(true))),
    new Promise(resolve => setTimeout(() => resolve(false), 30_000).unref()),
  ]);
  assert.equal(ended, true, "the server must not outlive the app");
  return fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "";
}

for (const [event, leave] of [
  ["dies", child => child.disconnect()],
  ["quits", child => child.send({ type: "shutdown" })],
]) {
  test(`stops the server when the app ${event} while the server is still starting`, { timeout: 60_000 }, async t => {
    const log = await leaveWhileStarting(t, child => child.on("message", message => { if (message === "starting") leave(child); }));
    assert.equal(log, "started stopped");
  });

  test(`does not start the server any more when the app ${event} before that`, { timeout: 60_000 }, async t => {
    assert.equal(await leaveWhileStarting(t, leave), "");
  });
}
