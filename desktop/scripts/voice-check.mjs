// Proves that the voice engine works on this computer, without a microphone:
// each persona says a sentence, and the recogniser has to understand it. It goes
// the whole way the app does: page, preload, main process, engine processes.
//
//   npm run voice-check                                this checkout
//   npm run voice-check -- release/win-unpacked        the engine inside a packaged app
//   npm run voice-check -- --install                   download missing models first
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { app, BrowserWindow } from "electron";

const TIME_LIMIT_MS = 3 * 60_000;
const SENTENCES = {
  jarvis: "Good evening, sir. The build finished, and every test has passed.",
  ultron: "Three agents are working. One of them needs your approval.",
};
/** Of all words said, this many have to be understood. */
const UNDERSTOOD = 0.85;

const options = process.argv.slice(2).filter((argument) => !argument.endsWith("voice-check.mjs"));
const wantsInstall = options.includes("--install");
const packaged = options.find((option) => !option.startsWith("-"));
const source = packaged ? path.resolve(packaged, "resources", "app.asar", "src") : path.resolve(import.meta.dirname, "..", "src");
const { VoiceEngine, serveVoice } = createRequire(import.meta.url)(path.join(source, "voice", "engine.js"));

/** Runs in the page, so it can use nothing from this file. */
async function converse({ sentences, wantsInstall }) {
  const { voice } = window.wisposDesktop;
  const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

  const began = performance.now();
  const status = await new Promise((resolve) => {
    const look = (now) => {
      if (now.phase === "installing") console.log(now.detail);
      if (now.phase === "needs-install" && wantsInstall) void voice.install();
      else if (["ready", "error", "needs-install"].includes(now.phase)) resolve(now);
    };
    voice.onStatus(look);
    void voice.start();
  });
  if (status.phase !== "ready") return { status };
  const readyMs = performance.now() - began;

  const port = await new Promise((resolve) => {
    window.addEventListener("message", ({ source, data, ports }) => {
      if (source === window && data?.type === "wispos:voice-port") resolve(ports[0]);
    });
    voice.connect();
  });
  let events = [];
  port.onmessage = ({ data }) => events.push({ ...data, at: performance.now() });
  const eventually = async (isIt) => {
    for (;;) {
      const event = events.find(isIt);
      if (event) return event;
      const problem = events.find(({ type }) => type === "error");
      if (problem) throw new Error(problem.message);
      await pause(1);
    }
  };

  const speak = async (id, persona, text) => {
    const asked = performance.now();
    port.postMessage({ type: "speak", id, text, persona, speed: 1, last: true });
    const done = await eventually((event) => event.type === "speak-done" && event.id === id);
    const pieces = events.filter((event) => event.type === "audio" && event.id === id);
    const [{ sampleRate, at }] = pieces;
    const samples = pieces.flatMap(({ pcm }) => Array.from(pcm));
    const sound = Float32Array.from(samples.slice(0, samples.findLastIndex((sample) => sample !== 0) + 1));

    const context = new OfflineAudioContext(1, Math.ceil((sound.length / sampleRate) * 16_000), 16_000);
    const buffer = context.createBuffer(1, sound.length, sampleRate);
    buffer.copyToChannel(sound, 0);
    const player = new AudioBufferSourceNode(context, { buffer });
    player.connect(context.destination);
    player.start();
    const heard = (await context.startRendering()).getChannelData(0);
    return { heard, firstMs: at - asked, totalMs: done.at - asked, seconds: sound.length / sampleRate };
  };

  /** Plays sound to the engine as fast as a microphone would, with silence around it. */
  const listen = async (mode, sound) => {
    const [before, after] = mode === "hands-free" ? [8_000, 32_000] : [4_000, 0];
    const samples = new Float32Array(before + sound.length + after);
    samples.set(sound, before);
    events = [];
    port.postMessage({ type: "listen", mode });
    const start = performance.now();
    let ended = 0;
    for (let at = 0; at < samples.length; at += 512) {
      const pcm = new Float32Array(512);
      pcm.set(samples.subarray(at, at + 512));
      const due = start + ((at + 512) / 16_000) * 1_000 - performance.now();
      if (due > 0) await pause(due);
      port.postMessage({ type: "audio", pcm }, [pcm.buffer]);
      if (!ended && at + 512 >= before + sound.length) ended = performance.now();
    }
    if (mode === "push-to-talk") port.postMessage({ type: "end-turn" });
    await Promise.race([eventually(({ type }) => type === "final" || type === "no-speech"), pause(8_000)]);
    port.postMessage({ type: "listen", mode: "off" });
    const finals = events.filter(({ type }) => type === "final");
    return { text: finals.map(({ text }) => text).join(" "), partials: events.filter(({ type }) => type === "partial").length, afterMs: (finals.at(-1)?.at ?? NaN) - ended };
  };

  const personas = {};
  for (const [persona, text] of Object.entries(sentences)) {
    const { heard, ...speech } = await speak(persona, persona, text);
    personas[persona] = { said: text, speech, handsFree: await listen("hands-free", heard), pushToTalk: await listen("push-to-talk", heard) };
  }

  events = [];
  port.postMessage({ type: "speak", id: "long", text: `${sentences.jarvis} `.repeat(6), persona: "jarvis", speed: 1, last: true });
  await eventually(({ type }) => type === "audio");
  const cancelled = performance.now();
  port.postMessage({ type: "cancel-speech" });
  await pause(1_000);
  const lateMs = Math.max(0, ...events.map(({ at }) => at - cancelled));
  return { status, readyMs, personas, lateMs };
}

const wordsOf = (text) => text.toLowerCase().match(/[a-z']+/g) ?? [];

/** The share of `said` that comes back in `heard`, in the same order. */
function understood(said, heard) {
  const [one, two] = [wordsOf(said), wordsOf(heard)];
  let row = Array(two.length + 1).fill(0);
  for (const word of one) {
    const next = [0];
    two.forEach((other, index) => next.push(word === other ? row[index] + 1 : Math.max(row[index + 1], next[index])));
    row = next;
  }
  return row.at(-1) / Math.max(one.length, two.length);
}

const ms = (value) => (Number.isFinite(value) ? `${Math.round(value)} ms` : "never");

function report({ status, readyMs, personas, lateMs }) {
  if (status.phase === "needs-install") throw new Error(`The speech models are not installed (${status.detail}). Install them in WispOS, or add --install.`);
  if (status.phase !== "ready") throw new Error(status.detail);
  console.log(`Ready after ${(readyMs / 1_000).toFixed(1)} s. Hears on ${status.sttDevice}, speaks on ${status.ttsDevice}.`);
  const problems = [];
  for (const [persona, { said, speech, handsFree, pushToTalk }] of Object.entries(personas)) {
    console.log(`\n${persona} says       "${said}"`);
    console.log(`  hands-free      "${handsFree.text}", ${ms(handsFree.afterMs)} after the last word, ${handsFree.partials} partials`);
    console.log(`  push to talk    "${pushToTalk.text}", ${ms(pushToTalk.afterMs)} after the button`);
    console.log(`  first sound after ${ms(speech.firstMs)}; ${speech.seconds.toFixed(1)} s of speech made in ${(speech.totalMs / 1_000).toFixed(1)} s`);
    for (const { text } of [handsFree, pushToTalk]) if (understood(said, text) < UNDERSTOOD) problems.push(`${persona} was not understood`);
  }
  console.log(`\nInterrupted: last sound ${ms(lateMs)} after the request`);
  if (lateMs > 100) problems.push("speech went on after it was interrupted");
  if (problems.length) throw new Error(`${problems.join("; ")}.`);
}

async function check(engine) {
  const headers = { "content-type": "text/html", "content-security-policy": "default-src 'none'" };
  const server = http.createServer((_request, response) => response.writeHead(200, headers).end("<!doctype html><title>Voice check</title>"));
  await new Promise((resolve) => server.listen(0, "localhost", resolve));
  const origin = `http://localhost:${server.address().port}`;
  const window = new BrowserWindow({
    show: false,
    webPreferences: { preload: path.join(source, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  serveVoice(engine, window, [origin]);
  // Nothing here needs a permission, least of all the microphone.
  window.webContents.session.setPermissionRequestHandler((_page, _permission, answer) => answer(false));
  window.webContents.on("console-message", ({ message }) => console.log(message));
  await window.loadURL(origin);
  report(await window.webContents.executeJavaScript(`(${converse})(${JSON.stringify({ sentences: SENTENCES, wantsInstall })})`));
}

// Never the profile of the real app.
app.setPath("userData", path.join(os.tmpdir(), "wispos-voice-check"));
app.on("window-all-closed", () => {});
// Not awaited here: Electron is only ready once this file has been read to the end.
app.whenReady().then(async () => {
  const lines = [];
  const engine = new VoiceEngine({ directory: path.join(app.getPath("appData"), "WispOS", "voice-models"), log: (line) => lines.push(line) });
  const limit = new Promise((_resolve, reject) => {
    if (!wantsInstall) setTimeout(() => reject(new Error("It took too long.")), TIME_LIMIT_MS);
  });
  let exitCode = 0;
  try {
    await Promise.race([check(engine), limit]);
    console.log("\nPassed.");
  } catch (error) {
    exitCode = 1;
    console.error(`\nFailed: ${error.message}\n${lines.join("\n")}`);
  }
  engine.stop();
  app.exit(exitCode);
});
