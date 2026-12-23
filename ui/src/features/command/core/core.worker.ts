import { CoreEngine } from "./engine/engine";
import { serve } from "./engine/serve";
import type { FromRenderer, ToRenderer } from "./protocol";

/** The few worker globals used here; the UI compiles against the DOM library. */
interface WorkerScope {
  name: string;
  postMessage(message: FromRenderer, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent<ToRenderer>) => void): void;
  requestAnimationFrame(callback: (time: number) => void): number;
  cancelAnimationFrame(handle: number): void;
}

const scope = self as unknown as WorkerScope;

const receive = serve({
  emit: (message, transfer) => scope.postMessage(message, transfer),
  requestFrame: (callback) => scope.requestAnimationFrame(callback),
  cancelFrame: (handle) => scope.cancelAnimationFrame(handle),
  debug: scope.name ? JSON.parse(scope.name) : undefined,
}, (options) => new CoreEngine(options));

scope.addEventListener("message", (event) => receive(event.data));
