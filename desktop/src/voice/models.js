// The files the voice engine needs, and where they are on this computer.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/** speak.mjs needs its files together, and writes a few of its own next to them. */
const SPEECH_FOLDER = "kokoro-82m-v1.0";

const hearing = (repo, revision, file, bytes, sha256, what) => ({ name: file, file, what, repo: `handy-computer/${repo}`, revision, bytes, sha256, isShared: true });
const speaking = (file, bytes, sha256) => ({
  name: `${SPEECH_FOLDER}/${file}`, file, what: "the voices", repo: "csukuangfj/kokoro-multi-lang-v1_0", revision: "f7b96bb6bef5c5da4d3aa4f4e0498fbbf62dc78b", bytes, sha256,
});

/**
 * `name` is the path in our models folder, `file` the one in the repository.
 * `isShared`: a copy that another app keeps in the Hugging Face cache will do.
 */
const MODELS = {
  recogniser: hearing(
    "nemotron-3.5-asr-streaming-0.6b-gguf", "53ce288f69326b415aeef030cfcb02a08a8096dd", "nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf",
    751_094_240, "b94545b313b3223fda7b2857a52681da813935c2127643d1e9ff0c23d988089c", "speech recognition",
  ),
  voiceDetector: hearing(
    "silero-vad-v6.2-gguf", "a9b2d61c20ae4ddf3644edb34969e8185a485448", "silero-vad-v6.2-F32.gguf",
    1_241_056, "0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6", "voice detection",
  ),
  turnDetector: hearing(
    "smart-turn-v3.2-gguf", "c298dfe77553dc2f15a2b2ffee6d256abf96e82a", "smart-turn-v3.2-Q8_0.gguf",
    10_658_336, "23ff4cde7f41b2466cfe39ef273ef67d84c00fe203a732b808eafceecdb25982", "end of speech detection",
  ),
  synthesiser: speaking("model.onnx", 325_560_556, "b40f62b166ac8164b0627ef48a0b358eda0985e272fb03ef5252e7206305da11"),
  voices: speaking("voices.bin", 28_200_960, "1c5a5b983d3d50d8586d437a51f3faa2da7919ce76a013c081e65671a3447c29"),
  lexicon: speaking("lexicon-gb-en.txt", 6_366_635, "c4cbb37316f62210dff52718a7afcaae24f50c032cc75ab47ae67b831d1049e7"),
  tokens: speaking("tokens.txt", 687, "6ebb6bb288f20f3ae8d004d3c2ca27697da27c037d75e81a60e2a6a663f95425"),
  speller: {
    name: `${SPEECH_FOLDER}/speller.safetensors`,
    file: "model.safetensors",
    what: "pronunciation",
    repo: "PeterReid/graphemes_to_phonemes_en_gb",
    revision: "d8357d5067fa26a5c34134d6bbcf4bbf000c0ac8",
    bytes: 3_011_692,
    sha256: "4994f474bb6f4584076a4e98189caaec11aa3f773a0d82d5bc263a03dd07e703",
  },
};

const urlOf = ({ repo, revision, file }) => `https://huggingface.co/${repo}/resolve/${revision}/${file}`;

/** Handy keeps its models here. They are used in place and never changed. */
function sharedCopies({ repo, file, isShared }) {
  if (!isShared) return [];
  const { HF_HUB_CACHE, HF_HOME } = process.env;
  const hub = HF_HUB_CACHE || path.join(HF_HOME || path.join(os.homedir(), ".cache", "huggingface"), "hub");
  const snapshots = path.join(hub, `models--${repo.replace("/", "--")}`, "snapshots");
  try {
    return fs.readdirSync(snapshots).map((revision) => path.join(snapshots, revision, file));
  } catch {
    return [];
  }
}

const ownPath = (directory, { name }) => path.join(directory, name);

/** Every copy of a model that has the right size, our own first. */
function copiesOf(directory, model) {
  return [ownPath(directory, model), ...sharedCopies(model)].filter((file) => fs.statSync(file, { throwIfNoEntry: false })?.size === model.bytes);
}

/** Models that still have to be downloaded. */
const missingModels = (directory) => Object.values(MODELS).filter((model) => !copiesOf(directory, model).length);

module.exports = { MODELS, SPEECH_FOLDER, copiesOf, missingModels, ownPath, urlOf };
