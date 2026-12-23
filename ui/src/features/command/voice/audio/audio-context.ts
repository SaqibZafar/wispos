// `?worker&url` bundles each worklet with its imports into a file of its own,
// served from this origin as the page's content security policy requires.
import captureUrl from "./mic-capture.worklet.ts?worker&url";
import playerUrl from "./voice-player.worklet.ts?worker&url";

const IDLE_MS = 10_000;

/** The one AudioContext. Created on first use, suspended while nobody needs it. */
export class SharedAudioContext {
  private opening: Promise<AudioContext> | null = null;
  private users = 0;
  private idle: ReturnType<typeof setTimeout> | undefined;

  /** Every call needs one `release()`, also when it fails. */
  async acquire(): Promise<AudioContext> {
    this.users += 1;
    clearTimeout(this.idle);
    this.opening ??= this.open();
    const context = await this.opening;
    // Not awaited: a plain browser holds this back until the page is clicked.
    if (context.state === "suspended") void context.resume();
    return context;
  }

  release(): void {
    this.users -= 1;
    if (this.users > 0) return;
    clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.opening?.then((context) => context.suspend()).catch(() => undefined), IDLE_MS);
  }

  private async open(): Promise<AudioContext> {
    const context = new AudioContext({ latencyHint: "interactive" });
    try {
      await Promise.all([context.audioWorklet.addModule(captureUrl), context.audioWorklet.addModule(playerUrl)]);
      return context;
    } catch (error) {
      this.opening = null;
      void context.close();
      throw error;
    }
  }
}
