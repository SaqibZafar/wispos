import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { FRAME, Utterances } from "../src/voice/utterances.mjs";

/** Each character is a frame of 32 ms: "#" a voice, "~" something that may be one, "." silence. */
const LIKELIHOOD = { "#": 0.98, "~": 0.3, ".": 0.02 };

let events;
let transcriptions;
let finished; // What the turn model answers, by the number of frames of silence.
let text;
let utterances;

beforeEach(() => {
  events = [];
  transcriptions = [];
  finished = () => 0.95;
  text = async () => "open the tasks";
  utterances = new Utterances({
    detect: async (frame) => LIKELIHOOD[String.fromCharCode(frame[0])],
    forget: async () => {},
    isOver: async (audio) => {
      let silence = 0;
      while (audio.at(-FRAME * (silence + 1)) === ".".charCodeAt(0)) silence += 1;
      return finished(silence);
    },
    recognise: () => {
      const transcription = { frames: 0, state: "open" };
      transcriptions.push(transcription);
      return {
        feed: () => { transcription.frames += 1; },
        finish: async () => {
          transcription.state = "finished";
          return text();
        },
        abandon: () => { transcription.state = "abandoned"; },
      };
    },
    emit: ({ type, text: words }) => events.push(words ? `${type}: ${words}` : type),
  });
});

async function hear(sound) {
  for (const character of sound) await utterances.hear(new Float32Array(FRAME).fill(character.charCodeAt(0)));
  await utterances.settled;
}
const seconds = (count, character = ".") => character.repeat(Math.round((count * 1000) / 32));

test("hears nothing before it is told to listen", async () => {
  await hear("..#####........");
  assert.deepEqual(events, []);
});

test("hands-free: passes an utterance on, with the moment before it", async () => {
  await utterances.listen("hands-free");
  await hear(`${seconds(2)}##########`);
  assert.deepEqual(events, ["speech-start"]);
  assert.equal(transcriptions[0].frames, 9 + 10);
  await hear(seconds(0.3));
  assert.deepEqual(events, ["speech-start", "final: open the tasks"]);
});

test("hands-free: a click is not a voice", async () => {
  await utterances.listen("hands-free");
  await hear("....#....##.....#..#....");
  assert.deepEqual(events, []);
  assert.equal(transcriptions.length, 0);
});

test("hands-free: the less certain the end, the longer it waits", async () => {
  await utterances.listen("hands-free");
  finished = () => 0.8;
  await hear(`######${seconds(0.3)}######${seconds(0.4)}`);
  assert.deepEqual(events, ["speech-start"]);
  await hear(seconds(0.1));
  assert.deepEqual(events, ["speech-start", "final: open the tasks"]);

  finished = () => 0.01;
  await hear(`######${seconds(1.5)}`);
  assert.equal(events.length, 3);
  await hear(seconds(0.2));
  assert.equal(events.length, 4);
});

test("hands-free: one question about the end at a time", async () => {
  await utterances.listen("hands-free");
  let questions = 0;
  let answer;
  finished = () => new Promise((resolve) => {
    questions += 1;
    answer = resolve;
  });
  await hear(`######${seconds(1)}`);
  assert.equal(questions, 1);
  answer(0.1);
  await hear(seconds(0.1));
  assert.equal(questions, 2);
  answer(1);
  await hear(".");
  assert.deepEqual(events, ["speech-start", "final: open the tasks"]);
});

test("hands-free: goes on when the speaker goes on before the answer", async () => {
  await utterances.listen("hands-free");
  let answer;
  finished = () => new Promise((resolve) => { answer = resolve; });
  await hear(`######${seconds(0.26)}##`);
  answer(1);
  await hear("####");
  assert.deepEqual(events, ["speech-start"]);
});

test("hands-free: the next utterance waits for the text of the last one", async () => {
  await utterances.listen("hands-free");
  let finish;
  text = () => new Promise((resolve) => { finish = resolve; });
  const all = hear(`######${seconds(0.3)}######`);
  while (!finish) await new Promise((resolve) => setTimeout(resolve, 1));
  assert.deepEqual(events, ["speech-start"]);
  finish("first");
  await all;
  assert.deepEqual(events, ["speech-start", "final: first", "speech-start"]);
});

test("hands-free: the rest of a cancelled sentence is not a new one", async () => {
  await utterances.listen("hands-free");
  await hear("######");
  await utterances.cancelTurn();
  assert.deepEqual(events, ["speech-start", "no-speech"]);
  assert.equal(transcriptions[0].state, "abandoned");
  await hear(`####${seconds(0.3)}######${seconds(0.3)}`);
  assert.equal(events.length, 2);
  await hear(`${seconds(0.4)}######${seconds(0.3)}`);
  assert.deepEqual(events.slice(2), ["speech-start", "final: open the tasks"]);
});

test("push to talk: the button ends the turn, however long the pause before", async () => {
  await utterances.listen("push-to-talk");
  await hear(`..#####${seconds(3)}####`);
  assert.deepEqual(events, ["speech-start"]);
  await utterances.endTurn();
  await utterances.settled;
  assert.deepEqual(events, ["speech-start", "final: open the tasks"]);
});

test("push to talk: a quiet voice counts", async () => {
  await utterances.listen("push-to-talk");
  await hear("...~~~~");
  assert.deepEqual(events, ["speech-start"]);
});

test("push to talk: every turn ends with exactly one answer", async () => {
  await utterances.listen("push-to-talk");
  await hear(seconds(1));
  await utterances.endTurn();
  await utterances.settled;
  assert.deepEqual(events, ["no-speech"]);

  text = async () => "";
  await hear("######");
  await utterances.endTurn();
  await utterances.settled;
  assert.deepEqual(events, ["no-speech", "speech-start", "no-speech"]);
});

test("a cancelled text is not sent any more", async () => {
  await utterances.listen("push-to-talk");
  await hear("######");
  let finish;
  text = () => new Promise((resolve) => { finish = resolve; });
  await utterances.endTurn();
  await utterances.cancelTurn();
  finish("too late");
  await utterances.settled;
  assert.deepEqual(events, ["speech-start", "no-speech"]);
});

test("stops at once when the microphone is turned off", async () => {
  await utterances.listen("hands-free");
  await hear("######");
  await utterances.listen("off");
  await hear("##########");
  assert.deepEqual(events, ["speech-start", "no-speech"]);
});

test("ends an endless utterance", async () => {
  await utterances.listen("push-to-talk");
  await hear(seconds(61, "#"));
  assert.deepEqual(events, ["speech-start", "final: open the tasks", "speech-start"]);
});

test("a model that fails is noticed", async () => {
  await utterances.listen("push-to-talk");
  await hear("######");
  text = async () => { throw new Error("device lost"); };
  await utterances.endTurn();
  await assert.rejects(utterances.settled, /device lost/);
});
