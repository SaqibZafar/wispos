// Works out how an unknown word sounds from its letters. The network is
// PeterReid/graphemes_to_phonemes_en_gb (Apache-2.0): a BART with one layer on
// each side, small enough to run in plain JavaScript in a few milliseconds.
const GRAPHEMES = "____AIQWYabdfhijklmnpstuvwz'-.BCDEFGHJKLMNOPRSTUVXZcegoqrxy";
const PHONEMES = "____AIQWYabdfhijklmnpstuvwzðŋɑɒɔəɛɜɡɪɹʃʊʌʒʤʧˈˌːθᵊ";
const SIZE = 128;
const START = 1;
const END = 2;
const UNKNOWN = 3;
/** The position table has two rows that are never used. */
const FIRST_POSITION = 2;
const LONGEST = 62;

function readTensors(buffer) {
  const headerSize = Number(buffer.readBigUInt64LE(0));
  const header = JSON.parse(buffer.toString("utf8", 8, 8 + headerSize));
  const tensors = new Map();
  for (const [name, info] of Object.entries(header)) {
    if (name === "__metadata__") continue;
    const [from, to] = info.data_offsets.map((offset) => buffer.byteOffset + 8 + headerSize + offset);
    tensors.set(name, new Float32Array(buffer.buffer.slice(from, to)));
  }
  return tensors;
}

/** GELU as the network was trained with it, by an approximation of erf that is exact to 1e-7. */
function gelu(x) {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return x * 0.5 * (1 + (x < 0 ? -erf : erf));
}

export class Speller {
  #tensors;
  #known = new Map();

  constructor(buffer) {
    this.#tensors = readTensors(buffer);
  }

  /** The word's phonemes, in the alphabet Kokoro reads. */
  spell(word) {
    let phonemes = this.#known.get(word);
    if (phonemes === undefined) {
      phonemes = this.#generate(word.slice(0, LONGEST - 2));
      this.#known.set(word, phonemes);
    }
    return phonemes;
  }

  #generate(word) {
    const letters = [START, ...Array.from(word, (letter) => Math.max(GRAPHEMES.indexOf(letter), 0) || UNKNOWN), END];
    const encoder = "model.encoder.layers.0";
    const input = letters.map((token, position) => this.#embed("encoder", token, position));
    const memory = this.#keysAndValues(`${encoder}.self_attn`, input);
    const encoded = input.map((state) =>
      this.#feedForward(encoder, this.#attend(`${encoder}.self_attn`, `${encoder}.self_attn_layer_norm`, state, memory)));

    const decoder = "model.decoder.layers.0";
    const source = this.#keysAndValues(`${decoder}.encoder_attn`, encoded);
    const past = { keys: [], values: [] };
    let token = START;
    let phonemes = "";
    for (let position = 0; position < LONGEST; position += 1) {
      let state = this.#embed("decoder", token, position);
      const own = this.#keysAndValues(`${decoder}.self_attn`, [state]);
      past.keys.push(...own.keys);
      past.values.push(...own.values);
      state = this.#attend(`${decoder}.self_attn`, `${decoder}.self_attn_layer_norm`, state, past);
      state = this.#attend(`${decoder}.encoder_attn`, `${decoder}.encoder_attn_layer_norm`, state, source);
      token = this.#mostLikely(this.#feedForward(decoder, state));
      if (token === END) break;
      phonemes += token > UNKNOWN ? PHONEMES[token] ?? "" : "";
    }
    return phonemes;
  }

  #embed(side, token, position) {
    const words = this.#tensors.get("model.shared.weight");
    const positions = this.#tensors.get(`model.${side}.embed_positions.weight`);
    const state = new Float32Array(SIZE);
    for (let i = 0; i < SIZE; i += 1) state[i] = words[token * SIZE + i] + positions[(position + FIRST_POSITION) * SIZE + i];
    return this.#normalise(`model.${side}.layernorm_embedding`, state);
  }

  #linear(name, input) {
    const weight = this.#tensors.get(`${name}.weight`);
    const bias = this.#tensors.get(`${name}.bias`);
    const output = new Float32Array(bias.length);
    for (let row = 0; row < output.length; row += 1) {
      let sum = bias[row];
      for (let i = 0; i < input.length; i += 1) sum += weight[row * input.length + i] * input[i];
      output[row] = sum;
    }
    return output;
  }

  #normalise(name, state) {
    const scale = this.#tensors.get(`${name}.weight`);
    const shift = this.#tensors.get(`${name}.bias`);
    let mean = 0;
    for (const value of state) mean += value / SIZE;
    let variance = 0;
    for (const value of state) variance += (value - mean) ** 2 / SIZE;
    const deviation = Math.sqrt(variance + 1e-5);
    return state.map((value, i) => ((value - mean) / deviation) * scale[i] + shift[i]);
  }

  #keysAndValues(attention, states) {
    return {
      keys: states.map((state) => this.#linear(`${attention}.k_proj`, state)),
      values: states.map((state) => this.#linear(`${attention}.v_proj`, state)),
    };
  }

  #attend(attention, norm, state, { keys, values }) {
    const query = this.#linear(`${attention}.q_proj`, state);
    const scores = keys.map((key) => {
      let sum = 0;
      for (let i = 0; i < SIZE; i += 1) sum += key[i] * query[i];
      return sum / Math.sqrt(SIZE);
    });
    const highest = Math.max(...scores);
    const weights = scores.map((score) => Math.exp(score - highest));
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    const mixed = new Float32Array(SIZE);
    values.forEach((value, index) => {
      for (let i = 0; i < SIZE; i += 1) mixed[i] += (weights[index] / total) * value[i];
    });
    const output = this.#linear(`${attention}.out_proj`, mixed);
    return this.#normalise(norm, state.map((value, i) => value + output[i]));
  }

  #feedForward(layer, state) {
    const output = this.#linear(`${layer}.fc2`, this.#linear(`${layer}.fc1`, state).map(gelu));
    return this.#normalise(`${layer}.final_layer_norm`, state.map((value, i) => value + output[i]));
  }

  #mostLikely(state) {
    const words = this.#tensors.get("model.shared.weight");
    const bias = this.#tensors.get("final_logits_bias");
    let best = END;
    let bestScore = -Infinity;
    for (let token = 0; token < bias.length; token += 1) {
      let score = bias[token];
      for (let i = 0; i < SIZE; i += 1) score += words[token * SIZE + i] * state[i];
      if (score > bestScore) [best, bestScore] = [token, score];
    }
    return best;
  }
}
