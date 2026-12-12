// Runs the Wispos server as a child of the desktop app. The app sends
// "shutdown" over IPC so the embedded PostgreSQL stops in order; a hard kill
// leaves postgres.exe holding its port.
import { pathToFileURL } from "node:url";

const entry = process.argv[2];
if (!entry) {
  console.error("server-host: missing server entry path");
  process.exit(2);
}

const { startServer } = await import(pathToFileURL(entry).href);
let started;
try {
  started = await startServer();
  process.send?.({ type: "ready", port: started.listenPort });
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
