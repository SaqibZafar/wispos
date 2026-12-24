// Runs the WispOS server as a child of the desktop app. The app sends
// "shutdown" over IPC so the embedded PostgreSQL stops in order; a hard kill
// leaves postgres.exe holding its port.
import { randomBytes } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [entry, root] = process.argv.slice(2);
if (!entry || !root) {
  console.error("server-host: usage: server-host.mjs <server entry> <checkout root>");
  process.exit(2);
}

// The CLI's onboarding creates these and the desktop app never runs it. Without
// the JWT secret agents get no PAPERCLIP_API_KEY and every call is a 401. The
// CLI's own helpers resolve the same instance .env as the server (same process,
// cwd and environment); the server loads that file when its config is imported.
const AGENT_SECRETS = [
  ["PAPERCLIP_AGENT_JWT_SECRET", "ensureAgentJwtSecret"],
  ["PAPERCLIP_TOOL_ACTION_SIGNING_SECRET", "ensureToolActionSigningSecret"],
];

async function ensureAgentSecrets() {
  let cliEnv = null;
  try {
    cliEnv = await import(pathToFileURL(path.join(root, "cli", "src", "config", "env.ts")).href);
  } catch (err) {
    console.error(`server-host: could not load the CLI env helpers: ${err?.message ?? err}`);
  }
  for (const [key, ensure] of AGENT_SECRETS) {
    try {
      if (!cliEnv) throw new Error("CLI env helpers unavailable");
      const { secret, created } = cliEnv[ensure]();
      process.env[key] = secret;
      if (created) console.log(`server-host: saved a new ${key} in ${cliEnv.resolvePaperclipEnvFile()}`);
    } catch (err) {
      console.error(`server-host: could not save ${key} (${err?.message ?? err}); using a temporary one until the next start`);
      if (!process.env[key]?.trim()) process.env[key] = randomBytes(32).toString("hex");
    }
  }
}

await ensureAgentSecrets();
const { startServer } = await import(pathToFileURL(entry).href);
let started;
try {
  started = await startServer();
  // The app may be gone by now. Without the callback that is an uncaught error, which skips the shutdown below.
  process.send?.({ type: "ready", port: started.listenPort }, () => {});
} catch (err) {
  console.error("server-host: server failed to start", err);
  process.send?.({ type: "failed", message: String(err?.message ?? err) });
  process.exit(1);
}

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  try {
    await started.shutdown("SIGTERM");
  } finally {
    process.exit(0);
  }
}

process.on("message", message => {
  if (message?.type === "shutdown") void stop();
});
// Parent gone (app crashed or was killed): shut down instead of orphaning.
process.on("disconnect", () => void stop());
// It may have gone while the server was still starting, before anyone listened.
if (process.send && !process.connected) void stop();
