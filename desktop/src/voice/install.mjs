// Brings the speech models onto this computer: checks the ones that are there and
// downloads the rest. A process of its own, because checking keeps a thread busy.
import { mkdir, readdir, rm, statfs } from "node:fs/promises";
import path from "node:path";
import { net } from "electron";
import { download, sha256, sizeOf } from "./download.mjs";
import { copiesOf, MODELS, ownPath, SPEECH_FOLDER, urlOf } from "./models.js";

const [directory] = process.argv.slice(2);
const REPORT_MS = 250;
/** Room for the files speak.mjs writes, and some air. */
const SPARE_BYTES = 100e6;

const tell = (message) => process.parentPort.postMessage(message);
const inMegabytes = (bytes) => Math.round(bytes / 1e6);

async function isInstalled(model) {
  for (const file of copiesOf(directory, model)) {
    if (await sha256(file) === model.sha256) return true;
    if (file === ownPath(directory, model)) await rm(file);
  }
  return false;
}

async function install() {
  const missing = [];
  for (const model of Object.values(MODELS)) {
    const target = ownPath(directory, model);
    await mkdir(path.dirname(target), { recursive: true });
    if (!(await isInstalled(model))) missing.push({ ...model, target, had: await sizeOf(`${target}.partial`) });
  }
  // What onnx-split.mjs made of the voice model cannot be checked, so it is made again.
  const made = (await readdir(path.join(directory, SPEECH_FOLDER))).filter((file) => /\.v\d+\.onnx$/.test(file));
  for (const file of made) await rm(path.join(directory, SPEECH_FOLDER, file));

  const total = missing.reduce((sum, { bytes }) => sum + bytes, 0);
  let done = 0;
  const needed = missing.reduce((sum, { bytes, had }) => sum + Math.max(0, bytes - had), 0) + SPARE_BYTES;
  const { bavail, bsize } = await statfs(directory);
  if (missing.length && bavail * bsize < needed) {
    throw new Error(`There is not enough room on the disk. The speech models need ${inMegabytes(needed)} MB more in ${directory}.`);
  }

  for (const model of missing) {
    let reported = 0;
    const onProgress = (received) => {
      if (performance.now() - reported < REPORT_MS && received < model.bytes) return;
      reported = performance.now();
      tell({ type: "progress", progress: (done + received) / total, detail: `Downloading ${model.what}: ${inMegabytes(done + received)} of ${inMegabytes(total)} MB` });
    };
    onProgress(model.had);
    try {
      await download({ ...model, url: urlOf(model) }, model.target, { fetch: (url, options) => net.fetch(url, options), onProgress });
    } catch (error) {
      if (error.code === "ENOSPC") throw new Error("The disk is full. Make some room and try again: the download goes on where it was.");
      const isOffline = /net::ERR_(INTERNET|NAME|CONNECTION|NETWORK|ADDRESS|PROXY|TIMED)/.test(error.message);
      const reason = isOffline ? "huggingface.co cannot be reached. Check the internet connection" : error.message.replace(/\.$/, "");
      throw new Error(`Downloading ${model.what} failed: ${reason}. Try again: it goes on where it was.`);
    }
    done += model.bytes;
  }
}

install().then(() => tell({ type: "done" }), (error) => tell({ type: "failed", detail: error.message }));
