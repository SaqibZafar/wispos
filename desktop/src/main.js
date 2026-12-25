// WispOS desktop: starts the local server from a WispOS checkout and shows the
// UI in an app window. Quitting the app shuts the server down in order.
const { app, BrowserWindow, dialog, ipcMain, session, shell, Menu } = require("electron");
const { fork, execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { VoiceEngine, serveVoice } = require("./voice/engine.js");
const { writeAgentShims, withPathFirst } = require("./agent-shims.js");
const { windowSettings, isFullScreenKey } = require("./window-state.js");
const { restartLimit, probeHealth, portOwner } = require("./server-watch.js");
const { moveSettings } = require("./settings-move.js");

// WISP on the keys of a phone. Not the Paperclip server's default, 3100: development servers of other projects like that
// one, too, and their tools end whatever listens there.
const PORT = Number(process.env.PORT || 9477);
const APP_URL = `http://localhost:${PORT}`;
const APP_ORIGINS = [APP_URL, `http://127.0.0.1:${PORT}`];
const STARTUP_TIMEOUT_MS = 6 * 60 * 1000; // first start runs migrations
const SHUTDOWN_TIMEOUT_MS = 20 * 1000;
/** A server that is still starting stops once it has started. */
const STARTING_SHUTDOWN_TIMEOUT_MS = 90 * 1000;
const MIN_NODE = [24, 11];
const BACKGROUND = "#070d13"; // the page colour of the command view, and of the start picture
/** The first moments belong to the window; the voice engine loads after that. */
const VOICE_DELAY_MS = 1000;
/** Another one for each start of the app. The page leaves the classic view when it changes (ui/index.html). */
const START_ID = crypto.randomUUID();

// Electron grants everything to every page. The UI keeps what it uses, and pages
// embedded in it keep the harmless part. The microphone has its own rule.
const APP_PERMISSIONS = new Set([
  "automatic-fullscreen", "clipboard-read", "clipboard-sanitized-write", "deprecated-sync-clipboard-read", "fileSystem",
  "fullscreen", "local-network", "local-network-access", "loopback-network", "notifications", "openExternal",
  "persistent-storage", "pointerLock", "screen-wake-lock", "speaker-selection",
]);
const EMBEDDED_PERMISSIONS = new Set(["clipboard-sanitized-write", "fullscreen"]);

let mainWindow = null;
/** The main window and the windows its pages opened; the splash is not one of them. */
const appWindows = new Set();
let settings = null;
let splashWindow = null;
let voice = null;
let serverProcess = null; // null when attached to a server started elsewhere
let serverIsReady = false;
let quitting = false;
let failed = false; // a message about it is open, and its buttons decide what happens next
const mayRestartServer = restartLimit();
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
  return path.join(__dirname, "icon.ico");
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

const windowState = (win, fullScreen = win.isFullScreen()) => ({ fullScreen, opensFullScreen: settings.get().opensFullScreen });

function tellWindow(win, fullScreen) {
  if (!win.isDestroyed()) win.webContents.send("window:state-changed", windowState(win, fullScreen));
}

/** `window.wisposDesktop.window` in preload.js. Only the app's own pages may use it, as with the voice. */
function serveWindow() {
  const appWindowOf = ({ sender, senderFrame }) => {
    const win = BrowserWindow.fromWebContents(sender);
    return win && appWindows.has(win) && senderFrame?.parent === null && APP_ORIGINS.includes(senderFrame.origin) ? win : null;
  };
  ipcMain.handle("window:state", event => {
    const win = appWindowOf(event);
    if (!win) throw new Error("This page may not use the window.");
    return windowState(win);
  });
  ipcMain.on("window:set-full-screen", (event, on) => {
    const win = appWindowOf(event);
    if (win && typeof on === "boolean") win.setFullScreen(on);
  });
  ipcMain.on("window:set-opens-full-screen", (event, on) => {
    if (!appWindowOf(event) || typeof on !== "boolean") return;
    settings.set({ opensFullScreen: on });
    for (const win of appWindows) tellWindow(win);
  });
}

/** The interface's settings belong to the address it was last opened at. When the port has changed since, they come along before a page opens. */
async function bringSettings() {
  const { port } = settings.get();
  if (port === PORT) return;
  try {
    const { count, problem } = await moveSettings(session.defaultSession, `http://localhost:${port}`, APP_URL);
    log(`${count} settings of the interface came along from port ${port}`);
    if (problem) log(`files in unfinished drafts did not: ${problem}`);
  } catch (err) {
    log(`the settings of the interface did not come along from port ${port}: ${err.message}`);
  }
  await settings.set({ port: PORT });
}

/** What every window of the app gets, the main one and those its pages open. */
function prepareAppWindow(win) {
  appWindows.add(win);
  win.on("closed", () => appWindows.delete(win));
  const page = win.webContents;

  // Links outside the app open in the default browser.
  page.setWindowOpenHandler(({ url }) => {
    if (isAppUrl(url)) return { action: "allow" };
    if (/^https?:|^mailto:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  page.on("will-navigate", (event, url) => {
    if (!isAppUrl(url)) {
      event.preventDefault();
      if (/^https?:|^mailto:/.test(url)) shell.openExternal(url);
    }
  });
  page.on("did-create-window", prepareAppWindow);

  // A page with unsaved text keeps its window open, and Electron says nothing about it: ask, as a browser does.
  page.on("will-prevent-unload", event => {
    const leave = dialog.showMessageBoxSync(win, {
      type: "question",
      title: "WispOS",
      message: "Leave without saving?",
      detail: "Something you wrote here is not saved yet. It is lost if you leave now.",
      buttons: ["Stay", "Leave without saving"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    }) === 1;
    if (leave) event.preventDefault(); // Electron then ignores the page's objection.
  });

  // F11 is handled here, before the page sees it: it works whatever has the focus and whatever state the page is in.
  page.on("before-input-event", (event, input) => {
    if (!isFullScreenKey(input)) return;
    event.preventDefault();
    if (!input.isAutoRepeat) win.setFullScreen(!win.isFullScreen());
  });
  win.on("enter-full-screen", () => tellWindow(win, true));
  win.on("leave-full-screen", () => tellWindow(win, false));
  // A renderer that is gone may not get keys any more; without Windows' title bar the window would have no way out.
  page.on("render-process-gone", (_event, { reason }) => {
    if (reason !== "clean-exit" && !win.isDestroyed() && win.isFullScreen()) win.setFullScreen(false);
  });
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 900,
    minHeight: 600,
    // Set here, not after the window shows, so that the small window never flashes first.
    fullscreen: settings.get().opensFullScreen,
    show: false,
    icon: iconPath(),
    autoHideMenuBar: true,
    title: "WispOS",
    backgroundColor: BACKGROUND,
    // Windows opened by its pages inherit these, the start id with them.
    webPreferences: {
      contextIsolation: true, nodeIntegration: false, sandbox: true, preload: path.join(__dirname, "preload.js"),
      additionalArguments: [`--wispos-start-id=${START_ID}`],
    },
  });
  limitPermissions(mainWindow.webContents.session);
  prepareAppWindow(mainWindow);

  voice = new VoiceEngine({
    directory: path.join(app.getPath("userData"), "voice-models"),
    quietMoment: new Promise(resolve => mainWindow.once("show", () => setTimeout(resolve, VOICE_DELAY_MS))),
    log,
  });
  serveVoice(voice, mainWindow, APP_ORIGINS);

  mainWindow.once("ready-to-show", () => {
    mainWindow.show();
    if (splashWindow && !splashWindow.isDestroyed()) splashWindow.close();
  });
  mainWindow.on("closed", () => { mainWindow = null; });
  mainWindow.loadURL(APP_URL);
}

async function fail(title, message) {
  log(`ERROR ${title}: ${message}`);
  // Whoever closes the app has no use for a message about it.
  if (failed || quitting) return;
  failed = true;
  if (splashWindow && !splashWindow.isDestroyed()) splashWindow.hide();
  const { response } = await dialog.showMessageBox({
    type: "error",
    title: `WispOS: ${title}`,
    message: title,
    detail: `${message}\n\nLogs: ${logsDir()}`,
    buttons: ["Try again", "Quit", "Open logs folder"],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (response === 2) await shell.openPath(logsDir());
  quitting = true;
  await stopServer();
  if (response === 0) app.relaunch();
  app.exit(1);
}

function serverReady(port) {
  serverIsReady = true;
  // The server takes the next free port when its own is taken, but the window would then show the program that has it.
  if (port !== PORT) {
    fail(
      "Another program is in the way",
      `${portOwner(PORT) ?? "Another program"} uses port ${PORT}, which WispOS needs. ` +
        "Often it is the development server of another project. Close it, then try again.",
    );
    return;
  }
  // A page that was reloaded while the server was away shows an error now.
  for (const win of appWindows) {
    if (win.webContents.mainFrame.url.startsWith("chrome-error:")) win.webContents.reload();
  }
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
  serverIsReady = false;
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
      PAPERCLIP_ONLY_SERVER: "true",
      PORT: String(PORT),
    },
  });
  serverProcess.stdout.pipe(serverLog, { end: false });
  serverProcess.stderr.pipe(serverLog, { end: false });
  let reason = null;
  serverProcess.on("message", message => {
    if (message?.type === "failed") {
      reason = message.message;
      log(`server reported failure: ${reason}`);
    }
    if (message?.type === "ready") serverReady(message.port);
  });
  serverProcess.on("exit", (code, signal) => {
    log(`server exited code=${code} signal=${signal}`);
    serverProcess = null;
    if (quitting || failed) return;
    // The open pages wait and go on by themselves once it answers again.
    if (mainWindow && mayRestartServer()) {
      log("starting the server again");
      startServer(root, node);
      return;
    }
    fail("The WispOS server stopped", `${reason ?? `It exited with code ${code ?? signal}.`} See server.log for details.`);
  });
}

async function waitForServer() {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (quitting || failed) return false;
    const health = await probeHealth(PORT);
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
    }, serverIsReady ? SHUTDOWN_TIMEOUT_MS : STARTING_SHUTDOWN_TIMEOUT_MS);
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
  settings = windowSettings(path.join(app.getPath("userData"), "settings.json"), log);
  serveWindow();
  createSplash();
  const settingsAreHere = bringSettings();

  if (await probeHealth(PORT)) {
    log("a WispOS server is already running; attaching to it");
    setSplashStatus("Connecting to the running server…");
    await settingsAreHere;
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
    await settingsAreHere;
    createMainWindow();
  } else if (!quitting && !failed) {
    fail("The WispOS server did not start", "It did not become ready in time. See server.log for details.");
  }
}

// The window's address stays localhost, where the interface keeps its settings. localhost can also mean ::1, where the
// development server of another project may use the same port. The WispOS server listens on 127.0.0.1.
app.commandLine.appendSwitch("host-resolver-rules", `MAP localhost:${PORT} 127.0.0.1`);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    // Opened again while it still closes: start once that is done.
    if (quitting) app.relaunch();
    else if (mainWindow) {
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
