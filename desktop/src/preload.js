// `window.wisposDesktop`: what the page may ask of the desktop app. Its types are
// in ui/src/features/command/contract.ts; the other ends are main.js and voice/engine.js.
const { contextBridge, ipcRenderer } = require("electron");

// Sound goes to the page and back without passing the main process. It does pass
// through here, because Electron loses buffers that a page transfers to a process.
ipcRenderer.on("voice:port", ({ ports: [engine] }) => {
  const { port1: page, port2 } = new MessageChannel();
  page.onmessage = ({ data }) => engine.postMessage(data);
  engine.onmessage = ({ data }) => page.postMessage(data, data?.pcm ? [data.pcm.buffer] : []);
  page.addEventListener("close", () => engine.close());
  engine.addEventListener("close", () => page.close());
  window.postMessage({ type: "wispos:voice-port" }, location.origin, [port2]);
});

// main.js passes it; a sandboxed preload cannot load main.js's modules to share the name.
const START_ID_SWITCH = "--wispos-start-id=";

contextBridge.exposeInMainWorld("wisposDesktop", {
  version: 1,
  startId: process.argv.find(arg => arg.startsWith(START_ID_SWITCH))?.slice(START_ID_SWITCH.length),
  window: {
    getState: () => ipcRenderer.invoke("window:state"),
    onState: (listener) => {
      const receive = (_event, state) => listener(state);
      ipcRenderer.on("window:state-changed", receive);
      return () => { ipcRenderer.off("window:state-changed", receive); };
    },
    setFullScreen: (on) => { ipcRenderer.send("window:set-full-screen", on); },
    setOpensFullScreen: (on) => { ipcRenderer.send("window:set-opens-full-screen", on); },
  },
  voice: {
    getStatus: () => ipcRenderer.invoke("voice:status"),
    onStatus: (listener) => {
      const receive = (_event, status) => listener(status);
      ipcRenderer.on("voice:status-changed", receive);
      return () => { ipcRenderer.off("voice:status-changed", receive); };
    },
    install: () => ipcRenderer.invoke("voice:install"),
    start: () => ipcRenderer.invoke("voice:start"),
    connect: () => { ipcRenderer.send("voice:connect"); },
  },
});
