import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { readWindowSettings, windowSettings, isFullScreenKey } = require("../src/window-state.js");
const here = path.dirname(fileURLToPath(import.meta.url));

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wispos window "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "settings.json");
}

test("without a readable settings file the app opens in a window, with the settings of the port it had at first", t => {
  const file = scratch(t);
  assert.deepEqual(readWindowSettings(file), { opensFullScreen: false, port: 3100 });
  for (const text of ["", "{", "null", "5", "[]", '{"opensFullScreen":"yes"}', '{"port":"9477"}', '{"port":94.77}']) {
    fs.writeFileSync(file, text);
    assert.deepEqual(readWindowSettings(file), { opensFullScreen: false, port: 3100 }, text);
  }
});

test("a settings file saved by Notepad, with a byte order mark and CRLF, is read", t => {
  const file = scratch(t);
  fs.writeFileSync(file, '\uFEFF{\r\n  "opensFullScreen": true\r\n}\r\n');
  assert.deepEqual(readWindowSettings(file), { opensFullScreen: true, port: 3100 });
});

test("the settings are kept for the next start, and the last change wins", async t => {
  const file = scratch(t);
  const settings = windowSettings(file, assert.fail);
  await settings.set({ port: 9477 });
  await settings.set({ opensFullScreen: true });
  assert.deepEqual(windowSettings(file, assert.fail).get(), { opensFullScreen: true, port: 9477 });
  settings.set({ opensFullScreen: false });
  settings.set({ opensFullScreen: true });
  await settings.set({ opensFullScreen: false });
  assert.deepEqual(settings.get(), { opensFullScreen: false, port: 9477 });
  assert.deepEqual(windowSettings(file, assert.fail).get(), { opensFullScreen: false, port: 9477 });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["settings.json"]);
});

test("a file held for a moment is replaced once it is free", async t => {
  const file = scratch(t);
  // A folder in its place makes the rename fail with EPERM on Windows, as a held file does.
  fs.mkdirSync(file);
  setTimeout(() => fs.rmdirSync(file), 120);
  await windowSettings(file, assert.fail).set({ opensFullScreen: true });
  assert.deepEqual(readWindowSettings(file), { opensFullScreen: true, port: 3100 });
});

test("a setting that cannot be saved still applies until the app quits, and the log says why", async t => {
  const file = scratch(t);
  fs.mkdirSync(file);
  const lines = [];
  const settings = windowSettings(file, line => lines.push(line));
  await settings.set({ opensFullScreen: true });
  assert.deepEqual(settings.get(), { opensFullScreen: true, port: 3100 });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /could not save .*settings\.json/);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["settings.json"], "no temporary file is left behind");
});

test("only F11 by itself toggles full screen", () => {
  const key = (input) => isFullScreenKey({ type: "keyDown", key: "F11", control: false, alt: false, meta: false, shift: false, ...input });
  assert.equal(key({}), true);
  assert.equal(key({ isAutoRepeat: true }), true, "a held key never reaches the page");
  assert.equal(key({ shift: true }), true);
  assert.equal(key({ type: "keyUp" }), false);
  assert.equal(key({ control: true }), false);
  assert.equal(key({ alt: true }), false);
  assert.equal(key({ meta: true }), false);
  assert.equal(key({ key: "Escape" }), false);
  assert.equal(key({ key: "F12" }), false);
});

/** Runs preload.js as Electron would, with a stand-in for its electron module. */
function loadPreload(argv) {
  const sent = [];
  const listeners = new Map();
  let exposed = null;
  const electron = {
    contextBridge: { exposeInMainWorld: (name, api) => { exposed = { name, api }; } },
    ipcRenderer: {
      invoke: async (channel) => { sent.push([channel]); return { fullScreen: true, opensFullScreen: false }; },
      send: (channel, ...args) => sent.push([channel, ...args]),
      on: (channel, listener) => listeners.set(channel, listener),
      off: (channel, listener) => { if (listeners.get(channel) === listener) listeners.delete(channel); },
    },
  };
  const source = fs.readFileSync(path.join(here, "..", "src", "preload.js"), "utf8");
  vm.runInNewContext(source, { require: (name) => { assert.equal(name, "electron"); return electron; }, process: { argv } });
  return { ...exposed, sent, listeners };
}

test("the page learns the id of this start and can drive the window", async () => {
  const { name, api, sent, listeners } = loadPreload(["electron", "--type=renderer", "--wispos-start-id=start-7"]);
  assert.equal(name, "wisposDesktop");
  assert.equal(api.startId, "start-7");
  assert.deepEqual(await api.window.getState(), { fullScreen: true, opensFullScreen: false });
  api.window.setFullScreen(false);
  api.window.setOpensFullScreen(true);
  assert.deepEqual(sent, [["window:state"], ["window:set-full-screen", false], ["window:set-opens-full-screen", true]]);

  const states = [];
  const stop = api.window.onState((state) => states.push(state));
  listeners.get("window:state-changed")({}, { fullScreen: false, opensFullScreen: true });
  assert.deepEqual(states, [{ fullScreen: false, opensFullScreen: true }]);
  stop();
  assert.equal(listeners.has("window:state-changed"), false);
});

test("without a start id the page is told none", () => {
  assert.equal(loadPreload(["electron"]).api.startId, undefined);
});
