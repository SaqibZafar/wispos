// Cuts Kokoro's ONNX graph into three, so each part can run where it is
// fastest: DirectML needs one fixed input size to be quick, and only the last
// part, which makes the sound, can be fed in windows of a fixed size.
//
// The weights stay in the original file. The three new files hold the graph
// nodes only (about 1 MB) and point into it, which ONNX calls external data.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

const FLOAT = 1;
const INT64 = 7;

/** Tensors at the two cuts, by the names they have in the pinned model file. */
export const TENSORS = {
  durations: "onnx::Shape_3411",
  prosodyByToken: "/text_encoder/Where_13_output_0",
  soundByToken: "/text_encoder_1/Where_7_output_0",
  prosodyByFrame: "/MatMul_output_0",
  soundByFrame: "/MatMul_1_output_0",
  pitch: "/If_output_0",
  energy: "/If_1_output_0",
};

const style = ["style", FLOAT, [1, 256]];
const pitch = [TENSORS.pitch, FLOAT, [1, "halfFrames"]];
const energy = [TENSORS.energy, FLOAT, [1, "halfFrames"]];
const PARTS = {
  encoder: {
    inputs: [["tokens", INT64, [1, "tokens"]], style, ["speed", FLOAT, [1]]],
    outputs: [[TENSORS.durations, INT64, ["tokens"]], [TENSORS.prosodyByToken, FLOAT, [1, 640, "tokens"]], [TENSORS.soundByToken, FLOAT, [1, 512, "tokens"]]],
  },
  prosody: { inputs: [[TENSORS.prosodyByFrame, FLOAT, [1, 640, "frames"]], style], outputs: [pitch, energy] },
  vocoder: { inputs: [[TENSORS.soundByFrame, FLOAT, [1, 512, "frames"]], pitch, energy, style], outputs: [["audio", FLOAT, ["samples"]]] },
};

/** The paths of the three parts next to `model`; they are made on first use. */
export function kokoroParts(model) {
  const files = Object.fromEntries(Object.keys(PARTS).map((part) => [part, model.replace(/\.onnx$/, `.${part}.v1.onnx`)]));
  if (Object.values(files).some((file) => !existsSync(file))) {
    const graph = readGraph(model);
    for (const [part, { inputs, outputs }] of Object.entries(PARTS)) {
      writeFileSync(`${files[part]}.partial`, cut(graph, inputs, outputs));
      renameSync(`${files[part]}.partial`, files[part]);
    }
  }
  return files;
}

// --------------------------------------------------- the few protobuf rules ONNX needs

function* fields(bytes, from = 0, to = bytes.length) {
  let at = from;
  const varint = () => {
    let value = 0;
    for (let scale = 1; ; scale *= 128) {
      const byte = bytes[at++];
      value += (byte & 127) * scale;
      if (byte < 128) return value;
    }
  };
  while (at < to) {
    const start = at;
    const key = varint();
    const id = Math.floor(key / 8);
    switch (key & 7) {
      case 0: varint(); break;
      case 1: at += 8; break;
      case 5: at += 4; break;
      case 2: {
        const length = varint();
        yield { id, start, from: at, to: at + length };
        at += length;
        continue;
      }
      default: throw new Error("This is not an ONNX file.");
    }
    yield { id, start, from: start, to: at };
  }
}

function varint(value) {
  const bytes = [];
  for (let rest = value; ; rest = Math.floor(rest / 128)) {
    if (rest < 128) return Buffer.from([...bytes, rest]);
    bytes.push((rest % 128) | 128);
  }
}

const numeric = (id, value) => Buffer.concat([varint(id * 8), varint(value)]);
const block = (id, ...parts) => {
  const body = Buffer.concat(parts.map((part) => (typeof part === "string" ? Buffer.from(part) : part)));
  return Buffer.concat([varint(id * 8 + 2), varint(body.length), body]);
};

// --------------------------------------------------- the graph

function readGraph(model) {
  const bytes = readFileSync(model);
  const text = ({ from, to }) => bytes.toString("utf8", from, to);
  const slice = ({ start, to }) => bytes.subarray(start, to);
  const graph = { file: path.basename(model), head: [], nodes: [], makers: new Map(), weights: new Map() };

  /** Names a subgraph (the branches of an If) takes from the graph around it. */
  const outerNames = (subgraph) => {
    const made = new Set();
    const needed = [];
    for (const field of fields(bytes, subgraph.from, subgraph.to)) {
      if (field.id !== 1 && field.id !== 12) continue;
      for (const part of fields(bytes, field.from, field.to)) {
        if (part.id === 1) needed.push(text(part));
        else if (field.id === 1 && part.id === 2) made.add(text(part));
        else if (field.id === 1 && part.id === 5) needed.push(...attributeNames(part));
      }
    }
    return needed.filter((name) => name && !made.has(name));
  };
  const attributeNames = (attribute) => [...fields(bytes, attribute.from, attribute.to)].filter(({ id }) => id === 6 || id === 11).flatMap(outerNames);

  for (const field of fields(bytes)) {
    if (field.id !== 7) {
      // Everything about the file, except notes that only described the whole model.
      if (field.id !== 14) graph.head.push(slice(field));
      continue;
    }
    for (const item of fields(bytes, field.from, field.to)) {
      if (item.id === 1) {
        const node = { bytes: slice(item), needs: [] };
        for (const part of fields(bytes, item.from, item.to)) {
          if (part.id === 1) node.needs.push(text(part));
          else if (part.id === 2) graph.makers.set(text(part), graph.nodes.length);
          else if (part.id === 5) node.needs.push(...attributeNames(part));
        }
        graph.nodes.push(node);
      } else if (item.id === 5) {
        const parts = [...fields(bytes, item.from, item.to)];
        const name = text(parts.find(({ id }) => id === 8));
        const data = parts.find(({ id, from, to }) => id === 9 && to - from >= 1024);
        graph.weights.set(name, !data ? slice(item) : block(5,
          ...parts.filter((part) => part !== data).map(slice),
          ...Object.entries({ location: graph.file, offset: data.from, length: data.to - data.from }).map(([key, value]) => block(13, block(1, key), block(2, String(value)))),
          numeric(14, 1)));
      }
    }
  }
  return graph;
}

/** The part of the graph between `inputs` and `outputs`, as an ONNX file. */
function cut({ head, nodes, makers, weights }, inputs, outputs) {
  const given = new Set(inputs.map(([name]) => name));
  const kept = new Set();
  const used = new Set();
  const seen = new Set();
  const wanted = outputs.map(([name]) => name);
  while (wanted.length) {
    const name = wanted.pop();
    if (!name || seen.has(name) || given.has(name)) continue;
    seen.add(name);
    if (weights.has(name)) used.add(name);
    else if (!makers.has(name)) throw new Error(`The voice model has no "${name}".`);
    else if (!kept.has(makers.get(name))) {
      kept.add(makers.get(name));
      wanted.push(...nodes[makers.get(name)].needs);
    }
  }
  const describe = (id) => ([name, type, shape]) => block(id, block(1, name), block(2, block(1, numeric(1, type),
    block(2, ...shape.map((size) => block(1, typeof size === "number" ? numeric(1, size) : block(2, size)))))));
  return Buffer.concat([...head, block(7,
    ...nodes.filter((_node, index) => kept.has(index)).map(({ bytes }) => bytes),
    block(2, "kokoro"),
    ...[...weights].filter(([name]) => used.has(name)).map(([, bytes]) => bytes),
    ...inputs.map(describe(11)), ...outputs.map(describe(12)))]);
}
