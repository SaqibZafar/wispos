import type { MicrophoneProblem } from "../copy";
import type { SharedAudioContext } from "./audio-context";

export class MicrophoneError extends Error {
  constructor(readonly problem: MicrophoneProblem, cause: unknown) {
    super(problem, { cause });
  }
}

export interface MicrophoneEvents {
  /** 512 samples, mono, 16 kHz. The buffer is the receiver's to keep. */
  onFrame: (pcm: Float32Array) => void;
  /** The device went away while it was in use. */
  onLost: () => void;
}

interface Capture {
  stream: MediaStream;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  worklet: AudioWorkletNode;
}

const PROBLEMS: Record<string, MicrophoneProblem> = {
  NotAllowedError: "denied", SecurityError: "denied", PermissionDeniedError: "denied",
  NotFoundError: "missing", OverconstrainedError: "missing", DevicesNotFoundError: "missing",
  NotReadableError: "busy", TrackStartError: "busy", AbortError: "busy",
};

export function microphoneProblem(error: unknown): MicrophoneProblem {
  const name = error && typeof error === "object" && "name" in error ? String(error.name) : "";
  return PROBLEMS[name] ?? "unavailable";
}

async function openStream(deviceId: string | null): Promise<MediaStream> {
  if (!navigator.mediaDevices) throw new DOMException("No media devices", "NotFoundError");
  const audio: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 };
  if (!deviceId) return navigator.mediaDevices.getUserMedia({ audio });
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: { ...audio, deviceId: { exact: deviceId } } });
  } catch (error) {
    // The chosen microphone is unplugged or was given a new id: use the default one.
    if (microphoneProblem(error) !== "missing") throw error;
    return navigator.mediaDevices.getUserMedia({ audio });
  }
}

const stopTracks = (stream: MediaStream) => stream.getTracks().forEach((track) => track.stop());

/** Holds the microphone only between `open()` and `close()`. */
export class Microphone {
  private capture: Capture | null = null;
  /** Counts openings, so one that was closed before the device answered lets go of it. */
  private attempt = 0;

  constructor(private readonly audio: SharedAudioContext, private readonly events: MicrophoneEvents) {}

  get isOpen(): boolean {
    return this.capture !== null;
  }

  get analyser(): AnalyserNode | null {
    return this.capture?.analyser ?? null;
  }

  /** Resolves true once audio flows, or false when it was closed meanwhile. Throws a MicrophoneError. */
  async open(deviceId: string | null): Promise<boolean> {
    this.close();
    const attempt = ++this.attempt;
    // Both take a moment, so neither waits for the other.
    const opening = openStream(deviceId);
    opening.catch(() => undefined);
    try {
      const context = await this.audio.acquire();
      const stream = await opening;
      if (attempt === this.attempt) {
        this.capture = this.connect(context, stream);
        return true;
      }
    } catch (error) {
      if (attempt === this.attempt) {
        this.letGo(opening);
        throw new MicrophoneError(microphoneProblem(error), error);
      }
    }
    this.letGo(opening);
    return false;
  }

  private letGo(opening: Promise<MediaStream>) {
    void opening.then(stopTracks, () => undefined);
    this.audio.release();
  }

  private connect(context: AudioContext, stream: MediaStream): Capture {
    const source = new MediaStreamAudioSourceNode(context, { mediaStream: stream });
    const analyser = new AnalyserNode(context, { fftSize: 1_024, smoothingTimeConstant: 0 });
    const worklet = new AudioWorkletNode(context, "wispos-mic-capture", { numberOfInputs: 1, numberOfOutputs: 1 });
    // The worklet's output is silent; being connected is what keeps it running.
    source.connect(analyser).connect(worklet).connect(context.destination);
    worklet.port.onmessage = ({ data }: MessageEvent<Float32Array>) => this.events.onFrame(data);
    stream.getAudioTracks()[0]?.addEventListener("ended", () => {
      if (this.capture?.stream !== stream) return;
      this.close();
      this.events.onLost();
    });
    return { stream, source, analyser, worklet };
  }

  /** Sends the last, unfinished frame and then lets go of the device. */
  async finish(): Promise<void> {
    const { capture } = this;
    if (!capture) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 250);
      capture.worklet.port.onmessage = ({ data }: MessageEvent<Float32Array | "flushed">) => {
        if (data !== "flushed") return this.events.onFrame(data);
        clearTimeout(timer);
        resolve();
      };
      capture.worklet.port.postMessage("flush");
    });
    if (this.capture === capture) this.close();
  }

  close(): void {
    this.attempt += 1;
    const { capture } = this;
    if (!capture) return;
    this.capture = null;
    stopTracks(capture.stream);
    capture.worklet.port.onmessage = null;
    capture.source.disconnect();
    capture.analyser.disconnect();
    capture.worklet.disconnect();
    this.audio.release();
  }
}
