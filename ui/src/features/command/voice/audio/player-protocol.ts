/** Page -> audio thread. Clips play in the order they are first mentioned. */
export type PlayerRequest =
  /** `pitch` below 1 plays slower and deeper; the engine speaks faster to make up for it. */
  | { type: "audio"; key: string; voice: number; pcm: Float32Array; sampleRate: number; pitch: number }
  | { type: "end"; key: string }
  | { type: "stop" };

/** Audio thread -> page. */
export type PlayerEvent = { type: "started"; key: string } | { type: "ended"; key: string };
