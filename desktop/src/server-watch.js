// What the app needs to know when its server stops or finds its port taken.
// Developer tools on the same computer end whatever listens on a port they want,
// or listen there themselves.
const { execFileSync } = require("node:child_process");
const http = require("node:http");

const RESTARTS = 3;
const WITHIN_MS = 10 * 60 * 1000;

/** Each call asks to start a stopped server again. A server that keeps stopping has a problem of its own, so then the answer is no. */
function restartLimit(now = Date.now) {
  let granted = [];
  return () => {
    granted = granted.filter(at => now() - at < WITHIN_MS);
    if (granted.length === RESTARTS) return false;
    granted.push(now());
    return true;
  };
}

/** What the WispOS server on a port of this computer says about itself, or null when it does not answer or another program does. */
function probeHealth(port) {
  return new Promise(resolve => {
    const request = http.get({ host: "127.0.0.1", port, path: "/api/health", timeout: 3000 }, response => {
      let body = "";
      response.on("data", chunk => { body += chunk; });
      response.on("end", () => {
        try {
          const health = JSON.parse(body);
          // Only the WispOS server names its commit, null when it has none.
          resolve(response.statusCode === 200 && "commit" in health ? health : null);
        } catch {
          resolve(null);
        }
      });
    });
    request.on("error", () => resolve(null));
    request.on("timeout", () => { request.destroy(); resolve(null); });
  });
}

/** The process id that listens on a port, from the output of `netstat -ano`. The state column is translated, a listener's remote port is always 0. */
function listenerOn(port, table) {
  for (const line of table.split(/\r?\n/)) {
    const [protocol, local, remote, , pid] = line.trim().split(/\s+/);
    if (protocol === "TCP" && local.endsWith(`:${port}`) && remote.endsWith(":0")) return Number(pid);
  }
  return null;
}

/** "node.exe (process 1234)" for the program that listens on a port of this computer, or null when there is none or Windows does not say. */
function portOwner(port) {
  const run = (command, args) => execFileSync(command, args, { encoding: "utf8", windowsHide: true, timeout: 10_000 });
  try {
    const pid = listenerOn(port, run("netstat", ["-ano"]));
    if (pid === null) return null;
    const name = /^"([^"]+)"/.exec(run("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"]).trim())?.[1];
    return name ? `${name} (process ${pid})` : `Process ${pid}`;
  } catch {
    return null;
  }
}

module.exports = { restartLimit, probeHealth, listenerOn, portOwner };
