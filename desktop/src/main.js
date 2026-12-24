// WispOS desktop: starts the local server from a WispOS checkout and shows the
// UI in an app window. Quitting the app shuts the server down in order.
const { app, BrowserWindow, dialog, shell, Menu } = require("electron");
const { fork, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { VoiceEngine, serveVoice } = require("./voice/engine.js");
const { writeAgentShims, withPathFirst } = require("./agent-shims.js");

const PORT = Number(process.env.PORT || 3100);
const APP_URL = `http://localhost:${PORT}`;
const APP_ORIGINS = [APP_URL, `http://127.0.0.1:${PORT}`];
const STARTUP_TIMEOUT_MS = 6 * 60 * 1000; // first start runs migrations
const SHUTDOWN_TIMEOUT_MS = 20 * 1000;
const MIN_NODE = [24, 11];
const BACKGROUND = "#111111";
/** The first moments belong to the window; the voice engine loads after that. */
const VOICE_DELAY_MS = 1000;

// Electron grants everything to every page. The UI keeps what it uses, and pages
// embedded in it keep the harmless part. The microphone has its own rule.
const APP_PERMISSIONS = new Set([
  "automatic-fullscreen", "clipboard-read", "clipboard-sanitized-write", "deprecated-sync-clipboard-read", "fileSystem",
  "fullscreen", "local-network", "local-network-access", "loopback-network", "notifications", "openExternal",
  "persistent-storage", "pointerLock", "screen-wake-lock", "speaker-selection",
]);
const EMBEDDED_PERMISSIONS = new Set(["clipboard-sanitized-write", "fullscreen"]);

let mainWindow = null;
let splashWindow = null;
let voice = null;
let serverProcess = null; // null when attached to a server started elsewhere
let quitting = false;
let serverExited = false; // the exit handler already reported it
let logStream = null;

function appRoot() {
  if (process.env.WISPOS_ROOT) return path.resolve(process.env.WISPOS_ROOT);
  try {
    return require("../app-root.json").root;
  } catch {
    return path.resolve(__dirname, "..", "..");
  }
}

function logsDir() {
  const dir = path.join(app.getPath("userData"), "logs");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function log(line) {
  const text = `[${new Date().toISOString()}] ${line}\n`;
  logStream?.write(text);
}

function iconPath() {
  return path.join(__dirname, "icon.png");
}

// System Node runs the server: its native modules are built for Node's ABI,
// not Electron's.
function findNode() {
  const candidates = [];
  try {
    candidates.push(...execFileSync("where", ["node"], { encoding: "utf8", windowsHide: true }).split(/\r?\n/).filter(Boolean));
  } catch {}
  candidates.push(path.join(process.env.ProgramFiles || "C:\\Program Files", "nodejs", "node.exe"));
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const version = execFileSync(candidate, ["--version"], { encoding: "utf8", windowsHide: true }).trim();
      const [major, minor] = version.replace(/^v/, "").split(".").map(Number);
      if (major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1])) return { path: candidate, version };
      log(`skipping ${candidate}: ${version} is older than ${MIN_NODE.join(".")}`);
    } catch {}
  }
  return null;
}

function probeHealth() {
  return new Promise(resolve => {
    const req = http.get(`${APP_URL}/api/health`, { timeout: 3000 }, res => {
      let body = "";
      res.on("data", chunk => { body += chunk; });
      res.on("end", () => {
        try {
          resolve(res.statusCode === 200 ? JSON.parse(body) : null);
        } catch {
          resolve(null);
        }
      });
    });
    req.on("error", () => resolve(null));
    req.on("timeout", () => { req.destroy(); resolve(null); });
  });
}

function setSplashStatus(text) {
  if (splashWindow && !splashWindow.isDestroyed()) {
    splashWindow.webContents.executeJavaScript(`window.setStatus(${JSON.stringify(text)})`).catch(() => {});
  }
}

function createSplash() {
  splashWindow = new BrowserWindow({
    width: 420,
    height: 260,
    frame: false,
    resizable: false,
    show: false,
    center: true,
    icon: iconPath(),
    backgroundColor: BACKGROUND,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  splashWindow.loadFile(path.join(__dirname, "splash.html"));
  splashWindow.once("ready-to-show", () => splashWindow.show());
}

function isAppUrl(url) {
  return APP_ORIGINS.some(origin => url === origin || url.startsWith(`${origin}/`));
}

function limitPermissions(session) {
  const isAllowed = (permission, url, isMainFrame, media) => {
    if (permission === "media") return isMainFrame && isAppUrl(url) && media.length > 0 && media.every(kind => kind === "audio");
    return (isAppUrl(url) ? APP_PERMISSIONS : EMBEDDED_PERMISSIONS).has(permission);
  };
  session.setPermissionRequestHandler((_page, permission, answer, details) => {
    answer(isAllowed(permission, details.requestingUrl, details.isMainFrame, details.mediaTypes ?? []));
  });
  session.setPermissionCheckHandler((_page, permission, origin, details) =>
    isAllowed(permission, origin, details.isMainFrame, [details.mediaType]));
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 900,
    minHeight: 600,
    show: false,
    icon: iconPath(),
    autoHideMenuBar: true,
    title: "WispOS",
    backgroundColor: BACKGROUND,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: path.join(__dirname, "preload.js") },
  });
  limitPermissions(mainWindow.webContents.session);

  voice = new VoiceEngine({
    directory: path.join(app.getPath("userData"), "voice-models"),
    quietMoment: new Promise(resolve => mainWindow.once("show", () => setTimeout(resolve, VOICE_DELAY_MS))),
    log,
  });
  serveVoice(voice, mainWindow, APP_ORIGINS);

  // Links outside the app open in the default browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAppUrl(url)) return { action: "allow" };
    if (/^https?:|^mailto:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!isAppUrl(url)) {
      event.preventDefault();
      if (/^https?:|^mailto:/.test(url)) shell.openExternal(url);
    }
  });

  mainWindow.once("ready-to-show", () => {
    mainWindow.show();
    if (splashWindow && !splashWindow.isDestroyed()) splashWindow.close();
  });
  mainWindow.on("closed", () => { mainWindow = null; });
  mainWindow.loadURL(APP_URL);
}

async function fail(title, message) {
  log(`ERROR ${title}: ${message}`);
  if (splashWindow && !splashWindow.isDestroyed()) splashWindow.hide();
  const { response } = await dialog.showMessageBox({
    type: "error",
    title: `WispOS: ${title}`,
    message: title,
    detail: `${message}\n\nLogs: ${logsDir()}`,
    buttons: ["Quit", "Open logs folder"],
    defaultId: 0,
  });
  if (response === 1) await shell.openPath(logsDir());
  quitting = true;
  await stopServer();
  app.exit(1);
}

function startServer(root, node) {
  // Inside the monorepo, workspace packages export TypeScript sources, so the
  // server runs through tsx (as pnpm dev does) and serves the prebuilt UI.
  const entry = path.join(root, "server", "src", "index.ts");
  const serverLog = fs.createWriteStream(path.join(logsDir(), "server.log"), { flags: "a" });
  serverLog.write(`\n===== ${new Date().toISOString()} starting ${entry} with node ${node.version} =====\n`);

  // System Node can't read inside app.asar; the host script ships unpacked.
  const hostScript = path.join(__dirname, "server-host.mjs").replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  const shimDir = path.join(app.getPath("userData"), "bin");
  try {
    writeAgentShims(shimDir, root, node.path);
  } catch (err) {
    log(`could not write the paperclipai command for agents to ${shimDir}: ${err.message}`);
  }
  serverProcess = fork(hostScript, [entry, root], {
    cwd: path.join(root, "server"),
    execPath: node.path,
    execArgv: ["--import", "tsx"],
    silent: true,
    windowsHide: true,
    env: {
      ...withPathFirst(process.env, shimDir),
      ELECTRON_RUN_AS_NODE: undefined,
      NODE_ENV: "production",
      SERVE_UI: "true",
      PAPERCLIP_UI_DEV_MIDDLEWARE: "false",
      PAPERCLIP_MIGRATION_PROMPT: "never",
      PAPERCLIP_MIGRATION_AUTO_APPLY: "true",
      PORT: String(PORT),
    },
  });
  serverProcess.stdout.pipe(serverLog, { end: false });
  serverProcess.stderr.pipe(serverLog, { end: false });
  serverProcess.on("message", message => {
    if (message?.type === "failed") log(`server reported failure: ${message.message}`);
  });
  serverProcess.on("exit", (code, signal) => {
    log(`server exited code=${code} signal=${signal}`);
    serverProcess = null;
    serverExited = true;
    if (!quitting) {
      fail("The WispOS server stopped", `It exited with code ${code ?? signal}. See server.log for details.`);
    }
  });
}

async function waitForServer() {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (quitting || serverExited) return false;
    const health = await probeHealth();
    if (health) {
      setSplashStatus(health.status === "ok" ? "Opening WispOS…" : "Finishing startup…");
      if (health.status !== "error") return true;
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  return false;
}

function stopServer() {
  const child = serverProcess;
  if (!child) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      log("server did not stop in time; ending its process tree");
      try {
        execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
      } catch {}
      resolve();
    }, SHUTDOWN_TIMEOUT_MS);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      child.send({ type: "shutdown" });
    } catch {
      child.kill();
    }
  });
}

async function boot() {
  logStream = fs.createWriteStream(path.join(logsDir(), "desktop.log"), { flags: "a" });
  const root = appRoot();
  log(`starting; app root ${root}`);
  createSplash();

  const existing = await probeHealth();
  if (existing) {
    log("a WispOS server is already running; attaching to it");
    setSplashStatus("Connecting to the running server…");
    createMainWindow();
    return;
  }

  const missing = [
    ["server", "node_modules", "tsx"],
    ["packages", "plugins", "sdk", "dist", "index.js"],
    ["ui", "dist", "index.html"],
  ].filter(parts => !fs.existsSync(path.join(root, ...parts)));
  if (missing.length > 0) {
    return fail(
      "WispOS is not set up yet",
      `Missing in ${root}:\n${missing.map(parts => "  " + parts.join("/")).join("\n")}\n\n` +
        "Open PowerShell in that folder and run:\n  pnpm install\n  node scripts/agent-preflight.mjs --deps-only\n  pnpm --filter @paperclipai/ui build",
    );
  }
  const node = findNode();
  if (!node) {
    return fail("Node.js not found", `WispOS needs Node.js ${MIN_NODE.join(".")} or newer. Install it from nodejs.org and start WispOS again.`);
  }

  setSplashStatus("Starting the server…");
  startServer(root, node);
  if (await waitForServer()) {
    createMainWindow();
  } else if (!quitting && !serverExited) {
    fail("The WispOS server did not start", "It did not become ready in time. See server.log for details.");
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    boot();
  });

  app.on("window-all-closed", () => app.quit());

  app.on("before-quit", event => {
    if (voice) {
      voice.onStatus = () => {}; // the page would start it again
      voice.stop();
    }
    if (quitting || !serverProcess) return;
    event.preventDefault();
    quitting = true;
    log("quitting; shutting the server down");
    stopServer().finally(() => app.exit(0));
  });
}
