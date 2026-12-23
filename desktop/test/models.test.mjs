import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { MODELS, copiesOf, missingModels, ownPath, urlOf } from "../src/voice/models.js";

const model = { name: "ear.gguf", file: "ear.gguf", repo: "someone/ear-gguf", bytes: 3, isShared: true };
const { HF_HOME, HF_HUB_CACHE } = process.env;

let folder;
let own;
const put = async (file, content = "abc") => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
  return file;
};
const inCache = (cache, revision) => path.join(cache, "models--someone--ear-gguf", "snapshots", revision, "ear.gguf");
const setEnvironment = (values) => {
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
};

beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), "wispos-models-"));
  own = path.join(folder, "own");
  setEnvironment({ HF_HOME: path.join(folder, "hf"), HF_HUB_CACHE: undefined });
});
afterEach(async () => {
  setEnvironment({ HF_HOME, HF_HUB_CACHE });
  await rm(folder, { recursive: true, force: true });
});

test("uses the copy another app keeps, whatever its revision", async () => {
  const shared = await put(inCache(path.join(folder, "hf", "hub"), "0123abcd"));
  assert.deepEqual(copiesOf(own, model), [shared]);
  assert.deepEqual(copiesOf(own, { ...model, isShared: undefined }), []);
});

test("prefers its own copy", async () => {
  const shared = await put(inCache(path.join(folder, "hf", "hub"), "1"));
  const mine = await put(ownPath(own, model));
  assert.deepEqual(copiesOf(own, model), [mine, shared]);
});

test("looks where HF_HUB_CACHE points", async () => {
  setEnvironment({ HF_HUB_CACHE: path.join(folder, "elsewhere") });
  const shared = await put(inCache(path.join(folder, "elsewhere"), "1"));
  await put(inCache(path.join(folder, "hf", "hub"), "1"));
  assert.deepEqual(copiesOf(own, model), [shared]);
});

test("ignores files of the wrong size", async () => {
  await put(ownPath(own, model), "ab");
  assert.deepEqual(copiesOf(own, model), []);
});

test("misses everything on a new computer", () => {
  assert.deepEqual(missingModels(own), Object.values(MODELS));
});

test("pins every download", () => {
  for (const each of Object.values(MODELS)) {
    assert.match(urlOf(each), /^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+\/resolve\/[\da-f]{40}\/[\w.-]+$/);
    assert.match(each.sha256, /^[\da-f]{64}$/);
    assert.ok(Number.isInteger(each.bytes));
  }
});
