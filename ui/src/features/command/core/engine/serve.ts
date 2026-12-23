import type { CoreDebug, CoreLook, CoreSize, FromRenderer, RendererAgent, ToRenderer } from "../protocol";

/** What a renderer needs from the place it runs in: a worker or the page. */
export interface CoreHost {
  emit: (message: FromRenderer, transfer?: Transferable[]) => void;
  requestFrame: (callback: (time: number) => void) => number;
  cancelFrame: (handle: number) => void;
  debug?: CoreDebug;
}

export interface RendererOptions extends CoreHost {
  canvas: OffscreenCanvas | HTMLCanvasElement;
  size: CoreSize;
  look: CoreLook;
}

export interface CoreRenderer {
  resize(size: CoreSize): void;
  setLook(look: CoreLook): void;
  setAgents(agents: readonly RendererAgent[], rest: number): void;
  setRunning(running: boolean): void;
  input(mic: number, voice: number, px: number, py: number, hover: number): void;
  recycle(spent: readonly Float32Array[]): void;
  dispose(): void;
}

/** Drives a renderer from protocol messages. */
export function serve(host: CoreHost, create: (options: RendererOptions) => CoreRenderer): (message: ToRenderer) => void {
  let renderer: CoreRenderer | null = null;

  return (message) => {
    switch (message.type) {
      case "init":
        try {
          renderer = create({ ...host, canvas: message.canvas, size: message.size, look: message.look });
        } catch (error) {
          host.emit({ type: "failed", message: error instanceof Error ? error.message : String(error) });
        }
        return;
      case "size":
        renderer?.resize(message.size);
        return;
      case "look":
        renderer?.setLook(message.look);
        return;
      case "agents":
        renderer?.setAgents(message.agents, message.rest);
        return;
      case "run":
        renderer?.setRunning(message.running);
        return;
      case "input":
        renderer?.recycle(message.spent);
        renderer?.input(message.mic, message.voice, message.px, message.py, message.hover);
        return;
      case "dispose":
        renderer?.dispose();
        renderer = null;
        host.emit({ type: "disposed" });
    }
  };
}
