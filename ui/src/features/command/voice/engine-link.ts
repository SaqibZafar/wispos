import type { EngineEvent, EngineRequest, EngineStatus, VoiceAvailability, WisposDesktopBridge } from "../contract";

export interface EngineState {
  availability: VoiceAvailability;
  detail: string | null;
  installProgress: number | null;
  sttDevice: string | null;
  ttsDevice: string | null;
}

export interface EngineLinkEvents {
  onState: (state: EngineState) => void;
  onEvent: (event: EngineEvent) => void;
}

export const NO_ENGINE: EngineState = { availability: "unsupported", detail: null, installProgress: null, sttDevice: null, ttsDevice: null };
const CONNECTING: EngineState = { ...NO_ENGINE, availability: "starting" };

/** The port normally arrives within milliseconds; after this it is asked for again. */
const PORT_TIMEOUT_MS = 4_000;
const RETRY_MS = [500, 1_000, 3_000, 10_000, 30_000];

/**
 * Keeps a direct channel to the native engine open for as long as it runs:
 * starts it when it is stopped, and connects again after every restart.
 * "ready" means requests can be sent, not only that the engine says so.
 */
export class EngineLink {
  private bridge: WisposDesktopBridge | null = null;
  private port: MessagePort | null = null;
  private status: EngineStatus | null = null;
  private unsubscribe: (() => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private failures = 0;

  constructor(private readonly events: EngineLinkEvents) {}

  /** Safe to call again while it runs. */
  start(bridge: WisposDesktopBridge | null): void {
    if (this.unsubscribe) return;
    this.bridge = bridge;
    if (bridge?.version !== 1) return this.events.onState(NO_ENGINE);
    window.addEventListener("message", this.receivePort);
    this.unsubscribe = bridge.voice.onStatus((status) => this.receiveStatus(status));
    this.events.onState(CONNECTING);
    void bridge.voice.getStatus().then((status) => {
      // A pushed status is newer than the one that was asked for.
      if (this.unsubscribe && !this.status) this.receiveStatus(status);
    }, (error: unknown) => this.fail(error));
  }

  stop(): void {
    if (!this.unsubscribe) return;
    this.unsubscribe();
    this.unsubscribe = null;
    window.removeEventListener("message", this.receivePort);
    clearTimeout(this.timer);
    this.status = null;
    this.failures = 0;
    this.dropPort();
    // Whoever looks before the next start must not find the last one's "ready".
    this.events.onState(CONNECTING);
  }

  /** Also the way out of an error: it verifies the models and starts the engine again. */
  install(): void {
    void this.bridge?.voice.install().catch((error: unknown) => this.fail(error));
  }

  send(request: EngineRequest): boolean {
    if (!this.port) return false;
    this.port.postMessage(request, request.type === "audio" ? [request.pcm.buffer] : []);
    return true;
  }

  private receiveStatus(status: EngineStatus) {
    this.status = status;
    clearTimeout(this.timer);
    if (status.phase !== "ready") this.dropPort();
    if (status.phase === "stopped") this.retry(() => void this.bridge?.voice.start().catch((error: unknown) => this.fail(error)));
    else if (status.phase === "ready" && !this.port) this.connect();
    this.publish();
  }

  private publish() {
    const { status } = this;
    if (!status) return;
    const connecting = status.phase === "stopped" || (status.phase === "ready" && !this.port);
    this.events.onState({
      availability: connecting ? "starting" : status.phase as VoiceAvailability,
      detail: status.detail,
      installProgress: status.phase === "installing" ? status.progress : null,
      sttDevice: status.sttDevice,
      ttsDevice: status.ttsDevice,
    });
  }

  private fail(error: unknown) {
    if (!this.unsubscribe) return;
    this.receiveStatus({
      phase: "error", progress: null, sttDevice: null, ttsDevice: null,
      detail: error instanceof Error && error.message ? error.message : "The speech engine did not answer.",
    });
  }

  private connect() {
    this.bridge?.voice.connect();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (!this.port) this.retry(() => this.connect());
    }, PORT_TIMEOUT_MS);
  }

  private retry(attempt: () => void) {
    const wait = this.failures ? RETRY_MS[Math.min(this.failures, RETRY_MS.length) - 1]! : 0;
    this.failures += 1;
    clearTimeout(this.timer);
    this.timer = setTimeout(attempt, wait);
  }

  private readonly receivePort = (event: MessageEvent) => {
    if (event.source !== window || (event.data as { type?: unknown } | null)?.type !== "wispos:voice-port") return;
    const port = event.ports[0];
    if (!port) return;
    this.dropPort();
    clearTimeout(this.timer);
    this.failures = 0;
    this.port = port;
    port.onmessage = ({ data }: MessageEvent<EngineEvent>) => {
      if (this.port === port) this.events.onEvent(data);
    };
    // The engine ended without a status change, or before one: ask again.
    port.addEventListener("close", () => {
      if (this.port !== port) return;
      this.port = null;
      if (this.status?.phase === "ready") this.retry(() => this.connect());
      this.publish();
    });
    this.publish();
  };

  private dropPort() {
    const { port } = this;
    this.port = null;
    if (!port) return;
    port.onmessage = null;
    port.close();
  }
}
