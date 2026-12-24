// The interface keeps its settings, its drafts and the files that wait in them
// in the browser inside the app, and a browser keeps such things by address,
// port included. When WispOS gets another port they come along; otherwise it
// would open as if it had never been used.
const { BrowserWindow } = require("electron");

/** Under /api, which the interface's service worker leaves alone. The app itself answers it. */
const PAGE = "/api/desktop/settings-move";
/** For the files in drafts, which can be large. The settings come along without them, too. */
const FILES_TIMEOUT_MS = 20_000;

/** Runs in a page of the old address, inside a page of the new one, and hands over what the old address has. */
async function send(to) {
  const done = request => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const settings = Object.entries(localStorage);
  const databases = [];
  let problem = null;
  try {
    for (const { name, version } of await indexedDB.databases()) {
      const database = await done(indexedDB.open(name));
      const stores = [];
      for (const storeName of database.objectStoreNames) {
        const store = database.transaction(storeName).objectStore(storeName);
        const { keyPath, autoIncrement } = store;
        const indexes = Array.from(store.indexNames, indexName => {
          const { keyPath: path, unique, multiEntry } = store.index(indexName);
          return { name: indexName, path, options: { unique, multiEntry } };
        });
        const [keys, values] = await Promise.all([done(store.getAllKeys()), done(store.getAll())]);
        stores.push({ name: storeName, options: { keyPath, autoIncrement }, indexes, keys, values });
      }
      database.close();
      databases.push({ name, version, stores });
    }
  } catch (err) {
    problem = String(err);
  }
  parent.postMessage({ settings, databases, problem }, to);
}

/**
 * Runs in a page of the new address and stores what the old one has. An address with settings keeps them: they are newer.
 * They are written last, so an address where a move was ended halfway has none, and the next start begins again.
 */
async function receive(from, page, filesTimeout) {
  if (localStorage.length > 0) return { count: 0, problem: null };
  const done = request => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  let { settings, databases, problem } = await new Promise(resolve => {
    addEventListener("message", ({ origin, data }) => { if (origin === from) resolve(data); });
    const frame = document.createElement("iframe");
    frame.src = from + page;
    document.body.append(frame);
  });
  const copyFiles = async () => {
    for (const { name, version, stores } of databases) {
      await done(indexedDB.deleteDatabase(name));
      const opening = indexedDB.open(name, version);
      opening.onupgradeneeded = () => {
        for (const { name: storeName, options, indexes } of stores) {
          const store = opening.result.createObjectStore(storeName, options);
          for (const index of indexes) store.createIndex(index.name, index.path, index.options);
        }
      };
      const database = await done(opening);
      for (const { name: storeName, options, keys, values } of stores) {
        const transaction = database.transaction(storeName, "readwrite");
        const store = transaction.objectStore(storeName);
        values.forEach((value, i) => (options.keyPath === null ? store.put(value, keys[i]) : store.put(value)));
        await new Promise((resolve, reject) => {
          transaction.oncomplete = resolve;
          transaction.onabort = () => reject(transaction.error);
        });
      }
      database.close();
    }
  };
  const tooLong = new Promise((_resolve, reject) => {
    setTimeout(reject, filesTimeout, `not done within ${filesTimeout / 1000} seconds`);
  });
  try {
    await Promise.race([copyFiles(), tooLong]);
  } catch (err) {
    problem = String(err);
  }
  for (const [key, value] of settings) localStorage.setItem(key, value);
  return { count: settings.length, problem };
}

/**
 * Brings what the interface has stored under one address of this computer to another one, and answers with the number
 * of settings and what went wrong with the files in drafts, if anything. The old address keeps its copy. Only for the
 * time before a page of the app is open: until it is done, no other page of this session can load.
 */
async function moveSettings(session, from, to, filesTimeout = FILES_TIMEOUT_MS) {
  const page = script => new Response(`<!doctype html><meta charset="utf-8"><body><script>${script}</script>`, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
  // Neither address is asked: another program may have the old port by now, and its page must not get in here.
  session.protocol.handle("http", ({ url }) => {
    if (url === from + PAGE) return page(`(${send})(${JSON.stringify(to)})`);
    if (url === to + PAGE) return page("");
    return new Response(null, { status: 404 });
  });
  const win = new BrowserWindow({ show: false, webPreferences: { session, contextIsolation: true, nodeIntegration: false, sandbox: true } });
  let timer;
  try {
    const moved = win.loadURL(to + PAGE)
      .then(() => win.webContents.executeJavaScript(`(${receive})(...${JSON.stringify([from, PAGE, filesTimeout])})`));
    const timeout = filesTimeout + 10_000;
    const noAnswer = new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer within ${timeout / 1000} seconds`)), timeout);
    });
    return await Promise.race([moved, noAnswer]);
  } finally {
    clearTimeout(timer);
    win.destroy();
    session.protocol.unhandle("http");
    session.flushStorageData();
  }
}

module.exports = { moveSettings };
