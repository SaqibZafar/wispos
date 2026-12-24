// What the main process knows about the app window before any page exists:
// the setting to open in full screen and the port the interface was last opened
// on, kept in a small file a person may also edit, and the key that toggles full
// screen in every page.
const fs = require("node:fs");
const path = require("node:path");

/** Waits before each new attempt to replace the file: a virus scanner or an editor can hold it for a moment. */
const RENAME_RETRY_MS = [50, 100, 200, 400];
/** Where WispOS ran until 0.5.0, which did not write its port down. */
const FORMER_PORT = 3100;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** A missing, empty or broken file means the defaults; Notepad may have saved it with a byte order mark. */
function readWindowSettings(file) {
  let saved = null;
  try {
    saved = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {}
  return {
    opensFullScreen: saved?.opensFullScreen === true,
    port: Number.isInteger(saved?.port) ? saved.port : FORMER_PORT,
  };
}

/** A reader never sees half a file: the new text is written beside it and then takes its place. */
async function writeAtomically(file, text) {
  const temp = `${file}.tmp`;
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.writeFile(temp, text);
  for (const wait of [...RENAME_RETRY_MS, null]) {
    try {
      return await fs.promises.rename(temp, file);
    } catch (err) {
      if (wait === null || !["EPERM", "EBUSY", "EACCES"].includes(err.code)) {
        await fs.promises.rm(temp, { force: true });
        throw err;
      }
      await sleep(wait);
    }
  }
}

/** The settings in memory and on disk. Saves run one after the other, so the last change is the one that stays. */
function windowSettings(file, log) {
  let current = readWindowSettings(file);
  let saving = Promise.resolve();
  return {
    get: () => current,
    set(patch) {
      current = { ...current, ...patch };
      const text = `${JSON.stringify(current, null, 2)}\n`;
      saving = saving.then(() => writeAtomically(file, text)).catch(err => log(`could not save ${file}: ${err.message}`));
      return saving;
    },
  };
}

/** F11 without Ctrl, Alt or the Windows key, from Electron's `before-input-event`. Repeats count, so a held key never reaches the page. */
const isFullScreenKey = input => input.type === "keyDown" && input.key === "F11" && !input.control && !input.alt && !input.meta;

module.exports = { readWindowSettings, windowSettings, isFullScreenKey };
