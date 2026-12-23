import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { download } from "../src/voice/download.mjs";

const CONTENT = Buffer.from(Array.from({ length: 300_000 }, (_, index) => (index * 7919) % 251));
const model = { bytes: CONTENT.length, sha256: createHash("sha256").update(CONTENT).digest("hex") };

let server;
let answers;
let ranges;
let directory;
let target;
let progress;

/** Sends everything that was asked for, or stops after `limit` bytes. */
const serve = (limit = Infinity) => (request, response) => {
  const from = Number(/bytes=(\d+)-/.exec(request.headers.range ?? "")?.[1] ?? 0);
  const rest = CONTENT.subarray(from);
  response.writeHead(from ? 206 : 200, { "content-length": rest.length });
  if (limit >= rest.length) return response.end(rest);
  response.write(rest.subarray(0, limit), () => setTimeout(() => response.destroy(), 20));
};
const fetchModel = (extra) => download(
  { ...model, url: `http://localhost:${server.address().port}/model`, ...extra }, target,
  { fetch, onProgress: (bytes) => progress.push(bytes), retryMs: [1, 1, 1], stalledMs: 200 },
);

before(() => new Promise((resolve) => {
  server = http.createServer((request, response) => {
    ranges.push(request.headers.range ?? null);
    (answers.shift() ?? serve())(request, response);
  }).listen(0, resolve);
}));
after(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(async () => {
  answers = [];
  ranges = [];
  progress = [];
  directory = await mkdtemp(path.join(os.tmpdir(), "wispos-download-"));
  target = path.join(directory, "model.bin");
});
afterEach(() => rm(directory, { recursive: true, force: true }));
const isComplete = async () => {
  assert.deepEqual(await readFile(target), CONTENT);
  assert.deepEqual(await readdir(directory), ["model.bin"]);
};

test("fetches a file and reports how far it is", async () => {
  await fetchModel();
  await isComplete();
  assert.equal(progress.at(-1), CONTENT.length);
});

test("goes on where the connection was lost", async () => {
  answers = [serve(100_000), serve(50_000)];
  await fetchModel();
  await isComplete();
  assert.deepEqual(ranges, [null, "bytes=100000-", "bytes=150000-"]);
});

test("goes on where an earlier run of the app stopped", async () => {
  await writeFile(`${target}.partial`, CONTENT.subarray(0, 120_000));
  await fetchModel();
  await isComplete();
  assert.deepEqual(ranges, ["bytes=120000-"]);
});

test("starts over when the server cannot continue", async () => {
  await writeFile(`${target}.partial`, "something else entirely");
  answers = [(_request, response) => response.end(CONTENT)];
  await fetchModel();
  await isComplete();
});

test("tries again when nothing arrives any more", async () => {
  answers = [(_request, response) => response.write(CONTENT.subarray(0, 1_000))];
  await fetchModel();
  await isComplete();
  assert.deepEqual(ranges, [null, "bytes=1000-"]);
});

test("throws a damaged file away", async () => {
  await assert.rejects(fetchModel({ sha256: "0".repeat(64) }), /arrived damaged/);
  assert.deepEqual(await readdir(directory), []);
});

test("does not repeat a request that is refused", async () => {
  answers = [(_request, response) => response.writeHead(404).end()];
  await assert.rejects(fetchModel(), /localhost answered with error 404/);
  assert.equal(ranges.length, 1);
});

test("gives up in the end, and keeps what it has", async () => {
  answers = [serve(1_000), ...Array(4).fill((_request, response) => response.writeHead(503).end())];
  await assert.rejects(fetchModel(), /answered with error 503/);
  assert.equal((await readFile(`${target}.partial`)).length, 1_000);
});
