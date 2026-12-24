// What a browser keeps by address can only be tried in a browser: node --test
// starts this file, and it starts itself once more inside Electron, without a
// visible window and with a profile of its own.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const require = createRequire(import.meta.url);
const RESULT = "settings-move result: ";

const PERSONA = '{"persona":"ultron","note":"\u2028 </script> \u{1F680}"}';
const SETTINGS = [["empty", ""], ["wispos.command-interface", PERSONA]];
const DRAFT = { id: "a", kind: "attachment", name: "n\u00f6te.txt", type: "text/plain", lastModified: 5, bytes: [104, 105, 0, 255] };

// Electron is ready only after this file has loaded, so nothing here may wait for that.
if (process.versions.electron) void insideElectron();
else await fromNode();

async function fromNode() {
  const { test } = await import("node:test");
  let electron = null;
  try {
    electron = require("electron");
  } catch {}

  test("settings and draft files come along to another port, once and unharmed", { skip: electron ? false : "Electron is not installed" }, async t => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "wispos move "));
    t.after(() => fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
    const { stdout } = await promisify(execFile)(electron, [fileURLToPath(import.meta.url), `--user-data-dir=${profile}`], { timeout: 30_000 });
    const line = stdout.split(/\r?\n/).find(text => text.startsWith(RESULT));
    assert.ok(line, stdout);
    const { moved, there, stillHere, visitsToTheOtherProgram, movedAgain, thereAfterwards, movedWithoutFiles, settingsThere } =
      JSON.parse(line.slice(RESULT.length));

    const everything = { settings: SETTINGS, version: 3, draft: DRAFT, people: [{ name: "Ada", id: 1 }] };
    assert.deepEqual(moved, { count: 2, problem: null });
    assert.deepEqual(there, everything, "everything is there, also after a move that was ended halfway");
    assert.deepEqual(stillHere, everything, "the old address keeps its copy");
    assert.equal(visitsToTheOtherProgram, 0, "whoever uses the old port now is not asked, nor can its page add anything");
    assert.deepEqual(movedAgain, { count: 0, problem: null });
    assert.deepEqual(thereAfterwards, everything, "an address with settings keeps them");
    assert.deepEqual(movedWithoutFiles, { count: 2, problem: "not done within 0.3 seconds" });
    assert.deepEqual(settingsThere, SETTINGS, "files that take too long do not hold the settings back");
  });
}

async function insideElectron() {
  const { app, BrowserWindow, session } = require("electron");
  // Electron would show an error in a message box and wait for a person.
  process.on("uncaughtException", err => { console.error(err); app.exit(1); });
  app.on("window-all-closed", () => {});
  try {
    const { moveSettings } = require("../src/settings-move.js");
    await app.whenReady();
    let visitsToTheOtherProgram = 0;
    let anotherProgram = false;
    const listen = answer => new Promise(resolve => {
      const server = http.createServer((_request, response) => {
        response.setHeader("content-type", "text/html");
        response.end(answer());
      }).listen(0, "127.0.0.1", () => resolve(`http://localhost:${server.address().port}`));
    });
    const old = await listen(() => {
      if (!anotherProgram) return "<!doctype html>";
      visitsToTheOtherProgram++;
      return "<!doctype html><script>localStorage.setItem('theirs', '1')</script>";
    });
    const next = await listen(() => "<!doctype html>");
    const another = await listen(() => "<!doctype html>");

    const at = async (address, action, ...args) => {
      const win = new BrowserWindow({ show: false });
      await win.loadURL(address);
      const result = await win.webContents.executeJavaScript(`(${action})(...${JSON.stringify(args)})`);
      win.destroy();
      return result;
    };

    await at(old, fill, SETTINGS, DRAFT);
    await at(next, () => new Promise(resolve => {
      const opening = indexedDB.open("drafts", 1);
      opening.onupgradeneeded = () => opening.result.createObjectStore("halfway");
      opening.onsuccess = () => { opening.result.close(); resolve(); };
    }));
    anotherProgram = true;
    const moved = await moveSettings(session.defaultSession, old, next);
    anotherProgram = false;
    const there = await at(next, read);
    const stillHere = await at(old, read);
    await at(another, fill, [["wispos.command-interface", "older"]], { ...DRAFT, id: "older" });
    const movedAgain = await moveSettings(session.defaultSession, another, next);
    const thereAfterwards = await at(next, read);

    // The copy has to wait for whoever has the database open: here for good, as with files that are far too large.
    const busy = await listen(() => "<!doctype html>");
    const holder = new BrowserWindow({ show: false });
    await holder.loadURL(busy);
    await holder.webContents.executeJavaScript(`(${fill})([], ${JSON.stringify(DRAFT)}).then(() => new Promise(resolve => {
      const opening = indexedDB.open("drafts");
      opening.onsuccess = () => { window.held = opening.result; resolve(); };
    }))`);
    const movedWithoutFiles = await moveSettings(session.defaultSession, old, busy, 300);
    holder.destroy();
    const settingsThere = await at(busy, () => Object.entries(localStorage).sort());
    console.log(RESULT + JSON.stringify({
      moved, there, stillHere, visitsToTheOtherProgram, movedAgain, thereAfterwards, movedWithoutFiles, settingsThere,
    }));
    app.exit(0);
  } catch (err) {
    console.error(err);
    app.exit(1);
  }
}

/** Runs in a page: settings, a draft with a file as the interface keeps it, and a store with a key and an index of its own. */
function fill(settings, { name, type, lastModified, bytes, ...draft }) {
  for (const [key, value] of settings) localStorage.setItem(key, value);
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open("drafts", 3);
    opening.onerror = () => reject(opening.error);
    opening.onupgradeneeded = () => {
      opening.result.createObjectStore("files");
      opening.result.createObjectStore("people", { keyPath: "id", autoIncrement: true }).createIndex("by-name", "name");
    };
    opening.onsuccess = () => {
      const transaction = opening.result.transaction(["files", "people"], "readwrite");
      transaction.objectStore("files").put([{ ...draft, file: new File([new Uint8Array(bytes)], name, { type, lastModified }) }], "draft");
      transaction.objectStore("people").put({ name: "Ada" });
      transaction.oncomplete = () => { opening.result.close(); resolve(); };
      transaction.onabort = () => reject(transaction.error);
    };
  });
}

/** Runs in a page: the same again, as plain values. */
function read() {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open("drafts");
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const database = opening.result;
      const transaction = database.transaction(["files", "people"]);
      const files = transaction.objectStore("files").get("draft");
      const people = transaction.objectStore("people").index("by-name").getAll("Ada");
      transaction.onabort = () => reject(transaction.error);
      transaction.oncomplete = async () => {
        const [{ file, ...draft }] = files.result;
        const { name, type, lastModified } = file;
        const bytes = [...new Uint8Array(await file.arrayBuffer())];
        database.close();
        resolve({
          settings: Object.entries(localStorage).sort(), version: database.version,
          draft: { ...draft, name, type, lastModified, bytes }, people: people.result,
        });
      };
    };
  });
}
