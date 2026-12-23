import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import path from "node:path";
import { beforeEach, mock, test } from "node:test";

// Stand-ins for Electron and for the models on disk.
let children;
let missing;
class Child extends EventEmitter {
  constructor(script, parameters) {
    super();
    Object.assign(this, { part: path.parse(script).name, parameters, sent: [], isKilled: false, stdout: new EventEmitter(), stderr: new EventEmitter() });
    children.push(this);
  }

  postMessage(message) {
    this.sent.push(message);
  }

  kill() {
    this.isKilled = true;
    this.emit("exit", 1);
  }
}
const ipcMain = Object.assign(new EventEmitter(), { handlers: new Map(), handle: (name, handler) => ipcMain.handlers.set(name, handler) });
const electron = {
  ipcMain,
  utilityProcess: { fork: (script, parameters) => new Child(script, parameters) },
  MessageChannelMain: class {
    port1 = {};
    port2 = {};
  },
};
const require = createRequire(import.meta.url);
const replace = (id, exports) => {
  const filename = require.resolve(id);
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
};
replace("electron", electron);
replace("../src/voice/models.js", { MODELS: {}, SPEECH_FOLDER: "speech", copiesOf: () => ["model"], missingModels: () => missing });
const { VoiceEngine, serveVoice } = require("../src/voice/engine.js");

let engine;
let phases;
const running = (part) => children.findLast((child) => child.part === part && !child.isKilled);
const isReady = (device = "GPU") => {
  for (const part of ["hear", "speak"]) running(part).emit("message", { type: "ready", device });
};
const start = async () => {
  await engine.start();
  isReady();
};
/** One part fails, and the engine has the time to start again. */
const crash = (part, how = (child) => child.emit("exit", 9)) => {
  how(running(part));
  mock.timers.tick(1_000);
};
const failing = (message) => (child) => child.emit("message", { type: "failed", message });
const devices = () => [running("hear").parameters.at(-1), running("speak").parameters.at(-1)];

mock.timers.enable({ apis: ["setTimeout", "Date"] });
beforeEach(() => {
  children = [];
  missing = [];
  phases = [];
  engine = new VoiceEngine({ directory: "models" });
  engine.onStatus = ({ phase }) => phases.push(phase);
});

test("is ready when both parts are, and starts only once", async () => {
  await Promise.all([engine.start(), engine.start()]);
  running("hear").emit("message", { type: "ready", device: "GeForce" });
  assert.equal(engine.status.phase, "starting");
  assert.equal(engine.connect(), null);
  running("speak").emit("message", { type: "ready", device: "DirectML" });
  assert.deepEqual(engine.status, { phase: "ready", progress: null, detail: null, sttDevice: "GeForce", ttsDevice: "DirectML" });
  assert.ok(engine.connect());
  await engine.start();
  assert.equal(engine.status.phase, "ready");
  assert.equal(children.length, 2);
});

test("loads nothing before the quiet moment, or when stopped by then", async () => {
  let isQuiet;
  engine = new VoiceEngine({ directory: "models", quietMoment: new Promise((resolve) => { isQuiet = resolve; }) });
  const started = engine.start();
  assert.equal(engine.status.phase, "starting");
  assert.equal(children.length, 0);
  engine.stop();
  isQuiet();
  await started;
  assert.equal(children.length, 0);
});

test("asks for the models, then installs them and starts", async () => {
  missing = [{ bytes: 1_500_000 }, { bytes: 1 }];
  await engine.start();
  assert.equal(engine.status.phase, "needs-install");
  assert.equal(engine.status.detail, "2 MB to download");

  engine.install();
  engine.install();
  const [installer] = children;
  installer.emit("message", { type: "progress", progress: 0.5, detail: "Halfway" });
  assert.deepEqual([engine.status.progress, engine.status.detail], [0.5, "Halfway"]);
  missing = [];
  installer.emit("message", { type: "done" });
  await null;
  assert.ok(installer.isKilled);
  assert.deepEqual(phases, ["needs-install", "installing", "installing", "starting"]);
  assert.deepEqual(children.map(({ part }) => part), ["install", "hear", "speak"]);
});

test("says why an installation failed, and can try again", () => {
  engine.install();
  running("install").emit("message", { type: "failed", detail: "The disk is full." });
  assert.deepEqual([engine.status.phase, engine.status.detail], ["error", "The disk is full."]);
  engine.install();
  running("install").emit("exit", 1);
  assert.match(engine.status.detail, /stopped halfway/);
});

test("comes back after a crash, and leaves the graphics card to a part that crashes twice", async () => {
  await start();
  crash("speak");
  for (const old of children.slice(0, 2)) old.emit("message", { type: "failed", message: "too late to matter" });
  assert.deepEqual(phases, ["starting", "ready", "starting"]);
  assert.deepEqual(children.map(({ part, isKilled }) => [part, isKilled]), [["hear", true], ["speak", true], ["hear", false], ["speak", false]]);
  assert.deepEqual(devices(), ["gpu", "gpu"]);
  isReady();
  crash("speak", failing("device removed"));
  assert.deepEqual(devices(), ["gpu", "cpu"]);
  isReady();
  assert.equal(engine.status.phase, "ready");
});

test("moves to the processor at once when the graphics card fails at the start", async () => {
  await engine.start();
  crash("hear", failing("no Vulkan"));
  assert.deepEqual(devices(), ["cpu", "gpu"]);
  crash("hear", failing("cannot read D:\\some folder\\models\\ear.gguf."));
  assert.deepEqual([engine.status.phase, engine.status.detail], ["error", "Speech recognition does not work: cannot read ear.gguf."]);
});

test("gives up on a start that takes too long", async () => {
  await engine.start();
  running("hear").emit("message", { type: "ready", device: "GPU" });
  mock.timers.tick(120_000);
  mock.timers.tick(1_000);
  assert.deepEqual(devices(), ["gpu", "cpu"]);
});

test("stops trying after four failures, until someone repairs it", async () => {
  await start();
  for (const part of ["hear", "speak", "hear"]) {
    crash(part);
    isReady();
  }
  crash("speak");
  assert.equal(engine.status.phase, "error");
  assert.equal(running("hear"), undefined);
  engine.install();
  running("install").emit("message", { type: "done" });
  await null;
  assert.deepEqual(devices(), ["gpu", "gpu"]);
});

test("forgets failures of long ago", async () => {
  await start();
  engine.connect();
  for (let time = 0; time < 6; time += 1) {
    crash("hear");
    isReady();
    engine.connect();
    mock.timers.tick(6 * 60_000);
  }
  assert.equal(engine.status.phase, "ready");
  assert.deepEqual(devices(), ["gpu", "gpu"]);
});

test("stops when no page has used it for a minute", async () => {
  await start();
  mock.timers.tick(59_000);
  engine.connect();
  engine.connect();
  const hear = running("hear");
  hear.emit("message", { type: "page-closed", page: 1 });
  mock.timers.tick(120_000);
  assert.equal(engine.status.phase, "ready");
  hear.emit("message", { type: "page-closed", page: 2 });
  mock.timers.tick(60_000);
  assert.equal(engine.status.phase, "stopped");
  assert.ok(children.every(({ isKilled }) => isKilled));
});

test("serves nothing but the app's own page", async () => {
  const page = Object.assign(new EventEmitter(), { sent: [], isDestroyed: () => false, send: (_name, status) => page.sent.push(status.phase), postMessage: () => page.sent.push("port") });
  serveVoice(engine, { webContents: page }, ["http://localhost:3100"]);
  const own = { sender: page, senderFrame: { parent: null, origin: "http://localhost:3100" } };
  const strangers = [
    { sender: {}, senderFrame: own.senderFrame },
    { sender: page, senderFrame: { parent: {}, origin: "http://localhost:3100" } },
    { sender: page, senderFrame: { parent: null, origin: "http://localhost:31000" } },
    { sender: page, senderFrame: null },
  ];
  for (const event of strangers) for (const handler of ipcMain.handlers.values()) assert.throws(() => handler(event), /may not use/);
  assert.equal(ipcMain.handlers.get("voice:status")(own).phase, "stopped");
  await ipcMain.handlers.get("voice:start")(own);
  isReady();
  for (const event of [...strangers, own]) ipcMain.emit("voice:connect", event);
  assert.deepEqual(page.sent, ["starting", "ready", "port"]);
});
