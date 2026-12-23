// Runs the voice engine: hear.mjs and speak.mjs, each a process of its own, so
// neither a model nor a graphics driver can hold up the app or take it down.
const { ipcMain, MessageChannelMain, utilityProcess } = require("electron");
const path = require("node:path");
const { MODELS, SPEECH_FOLDER, copiesOf, missingModels } = require("./models.js");

const NOTHING = { progress: null, detail: null, sttDevice: null, ttsDevice: null };
const PARTS = { hear: "Speech recognition", speak: "The voice" };
/** The very first start compiles shaders, and a slow disk has a gigabyte to read. */
const START_TIMEOUT_MS = 120_000;
const RESTART_MS = 1_000;
/** This many failures within the time below, and only a person can help. */
const MOST_FAILURES = 4;
const FAILURE_WINDOW_MS = 5 * 60_000;
/** Without a page to talk to, the engine gives the graphics memory back. */
const UNUSED_MS = 60_000;

// Child processes and native libraries need real files, which app.asar cannot offer.
const script = (file) => path.join(__dirname, file).replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);

const withoutFolders = (text) => text.replace(/[a-z]:\\(?:[^\\:*?"<>|]+\\)*/gi, "").replace(/\.$/, "");

class VoiceEngine {
  status = { phase: "stopped", ...NOTHING };
  onStatus = () => {};

  #directory;
  #quietMoment;
  #log;
  #processes = null;
  #timer;
  #failures = [];
  #devices = { hear: "gpu", speak: "gpu" };
  /** Pages are numbered, because news of a closed one can arrive after the next has connected. */
  #page = 0;

  /** Nothing is loaded before `quietMoment` resolves. */
  constructor({ directory, quietMoment = Promise.resolve(), log = () => {} }) {
    this.#directory = directory;
    this.#quietMoment = quietMoment;
    this.#log = log;
  }

  async start() {
    if (this.#isBusy()) return;
    const bytes = missingModels(this.#directory).reduce((sum, model) => sum + model.bytes, 0);
    if (bytes) return this.#set("needs-install", { detail: `${Math.ceil(bytes / 1e6)} MB to download` });
    this.#set("starting", { detail: "Loading the speech models" });
    await this.#quietMoment;
    if (this.status.phase === "starting" && !this.#processes) this.#run();
  }

  /** Checks every model, downloads what is missing or damaged, and starts the engine. */
  install() {
    if (this.#isBusy()) return;
    this.#end();
    this.#set("installing", { detail: "Checking the speech models" });
    const installer = this.#fork("install.mjs", [this.#directory]);
    const processes = { installer };
    const finish = (problem) => {
      if (this.#processes !== processes) return;
      this.#end();
      this.#failures = [];
      this.#devices = { hear: "gpu", speak: "gpu" };
      if (problem) return this.#set("error", { detail: problem });
      this.status = { phase: "stopped", ...NOTHING };
      void this.start();
    };
    this.#processes = processes;
    installer.on("message", ({ type, progress, detail }) => {
      if (type === "progress" && this.#processes === processes) this.#set("installing", { progress, detail });
      if (type === "done") finish();
      if (type === "failed") finish(detail);
    });
    installer.on("exit", () => finish("The installation stopped halfway. Try again: it goes on where it was."));
  }

  /** A direct line to the engine for the page, or null while there is no engine. */
  connect() {
    if (this.status.phase !== "ready") return null;
    clearTimeout(this.#timer);
    const { port1, port2 } = new MessageChannelMain();
    this.#processes.hear.postMessage({ type: "page", page: ++this.#page }, [port1]);
    return port2;
  }

  stop() {
    this.#end();
    this.#set("stopped");
  }

  #isBusy() {
    return ["installing", "starting", "ready"].includes(this.status.phase);
  }

  #set(phase, more) {
    this.status = { phase, ...NOTHING, ...more };
    this.onStatus(this.status);
  }

  #fork(file, parameters) {
    const child = utilityProcess.fork(script(file), parameters, { stdio: "pipe", serviceName: `WispOS voice: ${path.parse(file).name}` });
    for (const output of [child.stdout, child.stderr]) output.on("data", (data) => this.#log(`${file}: ${String(data).trimEnd()}`));
    return child;
  }

  #run() {
    const file = (model) => copiesOf(this.#directory, model)[0] ?? "";
    const { recogniser, voiceDetector, turnDetector } = MODELS;
    const hear = this.#fork("hear.mjs", [file(recogniser), file(voiceDetector), file(turnDetector), this.#devices.hear]);
    const speak = this.#fork("speak.mjs", [path.join(this.#directory, SPEECH_FOLDER), this.#devices.speak]);
    const processes = { hear, speak };
    this.#processes = processes;

    const devices = {};
    for (const [part, child] of Object.entries(processes)) {
      child.on("message", (message) => {
        if (this.#processes !== processes) return;
        if (message.type === "failed") this.#recover(part, message.message);
        if (message.type === "page-closed" && message.page === this.#page) this.#stopLater();
        if (message.type !== "ready") return;
        devices[part] = message.device;
        if (!devices.hear || !devices.speak) return;
        this.#stopLater();
        this.#set("ready", { sttDevice: devices.hear, ttsDevice: devices.speak });
        this.#log(`voice engine ready: hears on ${devices.hear}, speaks on ${devices.speak}`);
      });
      child.on("exit", (code) => {
        if (this.#processes === processes) this.#recover(part, `its process ended with code ${code}`);
      });
    }
    const { port1, port2 } = new MessageChannelMain();
    hear.postMessage({ type: "speech" }, [port1]);
    speak.postMessage({ type: "connect" }, [port2]);
    this.#timer = setTimeout(() => this.#recover(devices.hear ? "speak" : "hear", "it took too long to start"), START_TIMEOUT_MS);
  }

  /** Both start again: the page then begins from a clean state, whichever of them failed. */
  #recover(part, reason) {
    this.#log(`voice engine: ${part} failed on the ${this.#devices[part]}: ${reason}`);
    const wasReady = this.status.phase === "ready";
    this.#end();
    const now = Date.now();
    this.#failures = [...this.#failures.filter(({ at }) => now - at < FAILURE_WINDOW_MS), { part, at: now }];
    if (this.#failures.length >= MOST_FAILURES || (!wasReady && this.#devices[part] === "cpu")) {
      return this.#set("error", { detail: `${PARTS[part]} does not work: ${withoutFolders(reason)}.` });
    }
    // Once may be chance, such as a driver update. A graphics card that fails at the start, or twice, is not up to it.
    if (!wasReady || this.#failures.filter((failure) => failure.part === part).length > 1) this.#devices[part] = "cpu";
    this.#set("starting", { detail: "The speech engine stopped and is starting again" });
    this.#timer = setTimeout(() => this.#run(), RESTART_MS);
  }

  #stopLater() {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.stop(), UNUSED_MS);
  }

  #end() {
    clearTimeout(this.#timer);
    const processes = this.#processes ?? {};
    this.#processes = null;
    // Killed, not asked to exit: DirectML can hang while it cleans up, and then nothing ends the process any more.
    for (const child of Object.values(processes)) child.kill();
  }
}

/** The main process's end of preload.js. Only the page in `window` may use it, and only while it comes from one of `origins`. */
function serveVoice(engine, window, origins) {
  const page = window.webContents;
  const isApp = ({ sender, senderFrame }) => sender === page && senderFrame?.parent === null && origins.includes(senderFrame.origin);
  const serve = (request, answer) => ipcMain.handle(`voice:${request}`, (event) => {
    if (!isApp(event)) throw new Error("This page may not use the speech engine.");
    return answer();
  });
  serve("status", () => engine.status);
  serve("install", () => engine.install());
  serve("start", () => engine.start());
  ipcMain.on("voice:connect", (event) => {
    const port = isApp(event) && engine.connect();
    if (port) page.postMessage("voice:port", null, [port]);
  });
  engine.onStatus = (status) => {
    if (!page.isDestroyed()) page.send("voice:status-changed", status);
  };
}

module.exports = { VoiceEngine, serveVoice };
