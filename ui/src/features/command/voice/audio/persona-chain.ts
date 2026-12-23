import type { PersonaId } from "../../contract";

const semitones = (count: number) => 2 ** (count / 12);

/** Playback factor: below 1 is slower and deeper. */
export const VOICE_PITCH: Record<PersonaId, number> = { jarvis: 1, ultron: semitones(-3) };

/**
 * What to ask the engine for. Playing slower for depth also stretches the
 * words, so the engine speaks that much faster and the pace comes out right.
 */
export const engineSpeed = (persona: PersonaId, speechRate: number): number =>
  Math.round((speechRate * 100) / VOICE_PITCH[persona]) / 100;

type FilterShape = [type: BiquadFilterType, frequency: number, gain: number, q?: number];

/** Connects each node to the next and returns the last. */
function inSeries(first: AudioNode, ...rest: AudioNode[]): AudioNode {
  return rest.reduce((from, to) => from.connect(to), first);
}

const filters = (context: BaseAudioContext, shapes: readonly FilterShape[]) =>
  shapes.map(([type, frequency, gain, Q = 0.7]) => new BiquadFilterNode(context, { type, frequency, gain, Q }));

/** Decaying noise: a room of the given length whose high notes die first. */
function room(context: BaseAudioContext, seconds: number, darkness: number): ConvolverNode {
  const length = Math.round(context.sampleRate * seconds);
  const buffer = new AudioBuffer({ length, numberOfChannels: 2, sampleRate: context.sampleRate });
  for (let channel = 0; channel < 2; channel += 1) {
    const samples = buffer.getChannelData(channel);
    let smooth = 0;
    for (let index = 0; index < length; index += 1) {
      const age = index / length;
      // A one-pole low-pass that closes as the tail fades.
      smooth += (Math.random() * 2 - 1 - smooth) * (1 - darkness * (0.6 + 0.4 * age));
      samples[index] = smooth * (1 - age) ** 3;
    }
  }
  return new ConvolverNode(context, { buffer });
}

/** Adds a processed copy of `from` to `into` at the given strength. */
function blend(context: BaseAudioContext, from: AudioNode, into: AudioNode, gain: number, ...through: AudioNode[]) {
  inSeries(from, ...through, new GainNode(context, { gain })).connect(into);
}

/** Clean and warm, close to the microphone, with a hint of a small room. */
function jarvisChain(context: BaseAudioContext, input: AudioNode): AudioNode {
  const tone = inSeries(input, ...filters(context, [
    ["highpass", 70, 0],
    ["peaking", 190, 1.8, 0.8],
    ["peaking", 420, -1.2, 1],
    ["peaking", 3_200, 2.2, 0.9],
    ["highshelf", 8_500, 1.5],
  ]), new DynamicsCompressorNode(context, { threshold: -22, knee: 12, ratio: 2.2, attack: 0.006, release: 0.14 }));
  const output = new GainNode(context, { gain: 1.05 });
  tone.connect(output);
  blend(context, tone, output, 0.09, new DelayNode(context, { delayTime: 0.009 }), room(context, 0.16, 0.45));
  return output;
}

/** Heavy and metallic: the words stay clear because the untouched voice leads the mix. */
function ultronChain(context: BaseAudioContext, input: AudioNode): AudioNode {
  const body = inSeries(input, ...filters(context, [
    ["highpass", 45, 0],
    ["lowshelf", 170, 3.5],
    ["peaking", 480, -2, 1],
    ["peaking", 2_700, 4.5, 0.9],
  ]));
  const metal = new GainNode(context, { gain: 0.82 });
  body.connect(metal);

  // Ring modulation: multiplying by a low tone adds inharmonic, machine-like partials.
  const ring = new GainNode(context, { gain: 0 });
  const carrier = new OscillatorNode(context, { type: "sine", frequency: 62 });
  carrier.connect(ring.gain);
  carrier.start();
  blend(context, body, metal, 0.2, ring);

  // A very short echo fed back into itself rings like a plate.
  const plate = new DelayNode(context, { delayTime: 0.0062, maxDelayTime: 0.05 });
  const feedback = new GainNode(context, { gain: 0.42 });
  plate.connect(feedback).connect(plate);
  blend(context, body, metal, 0.24, plate, new BiquadFilterNode(context, { type: "bandpass", frequency: 1_900, Q: 0.5 }));

  const curve = new Float32Array(1_025);
  const drive = 1.7;
  for (let index = 0; index < curve.length; index += 1) curve[index] = Math.tanh(((index / 512) - 1) * drive) / Math.tanh(drive);
  const heat = new WaveShaperNode(context, { curve, oversample: "2x" });
  // The limiter adds gain of its own; this keeps both personas equally loud.
  const output = new GainNode(context, { gain: 0.86 });
  metal.connect(heat).connect(output);
  blend(context, heat, output, 0.16, new DelayNode(context, { delayTime: 0.018 }), room(context, 0.7, 0.8));

  return output.connect(new DynamicsCompressorNode(context, { threshold: -7, knee: 2, ratio: 18, attack: 0.002, release: 0.09 }));
}

/** Wires the persona's sound behind `input` and returns its last node. */
export function personaChain(context: BaseAudioContext, persona: PersonaId, input: AudioNode): AudioNode {
  return persona === "ultron" ? ultronChain(context, input) : jarvisChain(context, input);
}
