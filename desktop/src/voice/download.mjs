// Fetches one large file in a way that survives bad connections: what has arrived
// stays in "<file>.partial" and is continued, also after a restart of the app.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, rename, rm, stat } from "node:fs/promises";
import { pipeline } from "node:stream/promises";

const STALLED_MS = 30_000;
/** Waits before the next attempt. The count starts again whenever something arrived. */
const RETRY_MS = [1_000, 3_000, 8_000, 15_000];

/** Trying again at once would not help. */
export class Refused extends Error {}

export async function sha256(file) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file, { highWaterMark: 1 << 20 }), hash);
  return hash.digest("hex");
}

export async function sizeOf(file) {
  return (await stat(file).catch(() => null))?.size ?? 0;
}

/** Adds to `partial` whatever is still missing. */
async function receive(url, bytes, partial, { fetch, onProgress, stalledMs }) {
  const had = await sizeOf(partial);
  const stalled = new AbortController();
  const giveUp = () => stalled.abort(new Error("the connection stalled"));
  let timer = setTimeout(giveUp, stalledMs);
  try {
    const response = await fetch(url, { headers: had ? { range: `bytes=${had}-` } : {}, signal: stalled.signal });
    if (response.status === 416) {
      await rm(partial, { force: true });
      throw new Error("the server has a different file");
    }
    if (!response.ok) {
      const answer = `${new URL(url).hostname} answered with error ${response.status}`;
      throw response.status >= 500 || response.status === 429 || response.status === 408 ? new Error(answer) : new Refused(answer);
    }
    const isContinued = response.status === 206;
    let received = isContinued ? had : 0;
    const file = await open(partial, isContinued ? "a" : "w");
    try {
      for await (const chunk of response.body) {
        clearTimeout(timer);
        timer = setTimeout(giveUp, stalledMs);
        received += chunk.length;
        if (received > bytes) throw new Error("the server sent too much");
        await file.writeFile(chunk);
        onProgress(received);
      }
    } finally {
      await file.close();
    }
    if (received < bytes) throw new Error("the connection was lost");
  } finally {
    clearTimeout(timer);
  }
}

/** `onProgress` gets the number of bytes that are on the disk. */
export async function download({ url, bytes, sha256: expected }, target, { fetch, onProgress, retryMs = RETRY_MS, stalledMs = STALLED_MS }) {
  const partial = `${target}.partial`;
  for (let failures = 0; ;) {
    const before = await sizeOf(partial);
    if (before === bytes) break;
    if (before > bytes) await rm(partial);
    try {
      await receive(url, bytes, partial, { fetch, onProgress, stalledMs });
    } catch (error) {
      const now = await sizeOf(partial);
      failures = now > before ? 1 : failures + 1;
      if (now > bytes) await rm(partial);
      if (error instanceof Refused || error.code === "ENOSPC" || failures > retryMs.length) throw error;
      await new Promise((resolve) => setTimeout(resolve, retryMs[failures - 1]));
    }
  }
  if (await sha256(partial) !== expected) {
    await rm(partial);
    throw new Refused("it arrived damaged");
  }
  await rename(partial, target);
}
