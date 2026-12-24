import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { restartLimit, probeHealth, listenerOn, portOwner } = require("../src/server-watch.js");

test("a stopped server may start again three times in ten minutes, and again later", () => {
  let now = 1_000_000;
  const mayRestart = restartLimit(() => now);
  assert.deepEqual([mayRestart(), mayRestart(), mayRestart(), mayRestart()], [true, true, true, false]);
  now += 9 * 60_000;
  assert.equal(mayRestart(), false);
  now += 2 * 60_000;
  assert.equal(mayRestart(), true);
});

test("only the WispOS server counts as one, not another program on its port", async t => {
  let answer;
  const server = http.createServer((request, response) => {
    response.statusCode = request.url === "/api/health" ? answer.status : 404;
    response.end(answer.body);
  }).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await new Promise(resolve => server.once("listening", resolve));
  const { port } = server.address();

  answer = { status: 200, body: '{"status":"starting","commit":null}' };
  assert.deepEqual(await probeHealth(port), { status: "starting", commit: null });
  for (const other of [
    { status: 200, body: '{"status":"ok"}' },
    { status: 200, body: "<!doctype html>" },
    { status: 200, body: "true" },
    { status: 500, body: '{"commit":null}' },
  ]) {
    answer = other;
    assert.equal(await probeHealth(port), null, other.body);
  }
  await new Promise(resolve => server.close(resolve));
  assert.equal(await probeHealth(port), null);
});

test("the listener on a port is found in netstat's table in any language, and only on that port", () => {
  const table = [
    "", "Aktive Verbindungen", "",
    "  Proto  Lokale Adresse         Remoteadresse          Status           PID",
    "  TCP    127.0.0.1:13100        0.0.0.0:0              ABHÖREN         11",
    "  TCP    127.0.0.1:3100         127.0.0.1:50611        HERGESTELLT     12",
    "  TCP    127.0.0.1:50611        127.0.0.1:3100         HERGESTELLT     13",
    "  TCP    [::1]:3100             [::]:0                 ABHÖREN         14",
    "  UDP    0.0.0.0:3100           *:*                                    15", "",
  ].join("\r\n");
  assert.equal(listenerOn(3100, table), 14);
  assert.equal(listenerOn(3101, table), null);
});

test("the program on a port is named with its process id", { skip: process.platform !== "win32" }, async t => {
  const server = net.createServer().listen(0, "127.0.0.1");
  t.after(() => server.close());
  await new Promise(resolve => server.once("listening", resolve));
  const { port } = server.address();
  assert.equal(portOwner(port), `node.exe (process ${process.pid})`);
  await new Promise(resolve => server.close(resolve));
  assert.equal(portOwner(port), null);
});
