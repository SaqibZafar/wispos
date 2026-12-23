import assert from "node:assert/strict";
import { test } from "node:test";
import { Phonemizer, spellOut } from "../src/voice/phonemes.mjs";

/** Lines from lexicon-gb-en.txt. */
const LEXICON = `agent ˈ A ʤ ᵊ n t
and a n d
apple ˈ a p ᵊ l
been b i ː n
box b ˈ ɒ k s
can k a n
change ʧ ˈ A n ʤ
deploy d ɪ p l ˈ Y
file f ˈ I l
follow f ˈ ɒ l Q
has h a z
import ɪ m p ˈ ɔ ː t
is ɪ z
it ɪ t
log l ˈ ɒ ɡ
nasa n ˈ a s ə
ram ɹ ˈ a m
record ɹ ˈ ɛ k ɔ ː d
refactor ɹ i ː f ˈ a k t ə
socket s ˈ ɒ k ɪ t
stop s t ˈ ɒ p
the ð ə
up ˌ ʌ p
urgent ˈ ɜ ː ʤ ᵊ n t
wait w ˈ A t
warning w ˈ ɔ ː n ɪ ŋ
we w i ː
web w ˈ ɛ b
you j u ː`;

const phonemizer = new Phonemizer(LEXICON, { spell: (word) => `<${word}>` });

const SAID = {
  "little words by what follows them": [
    ["the file, the agent", "ðə fˈIl, ði ˈAʤᵊnt"],
    ["to file, to apple, to.", "tə fˈIl, tʊ ˈapᵊl, tuː."],
    ["a file, Plan A.", "ɐ fˈIl, <Plan> ˈA."],
  ],
  "words by the part they play": [
    ["we record a record", "wiː ɹɪkˈɔːd ɐ ɹˈɛkɔːd"],
    ["we import the import", "wiː ɪmpˈɔːt ði ˈɪmpɔːt"],
    ["I read it, can you read it, it has been read", "ˌI ɹˈɛd ɪt, kan juː ɹˈiːd ɪt, ɪt haz biːn ɹˈɛd"],
  ],
  "capitals as letters or as words": [
    ["the API and the CPU", "ði ˌApˌiːˈI and ðə sˌiːpˌiːjˈuː"],
    ["RAM and NASA", "ɹˈam and nˈasə"],
    ["PRs and URLs", "pˌiːˈɑːz and jˌuːˌɑːˈɛlz"],
    ["URGENT WARNING", "ˈɜːʤᵊnt wˈɔːnɪŋ"],
  ],
  "endings the lexicon lacks": [
    ["agents, files, boxes", "ˈAʤᵊnts, fˈIlz, bˈɒksɪz"],
    ["the agent's file", "ði ˈAʤᵊnts fˈIl"],
    ["stopped, deployed, waited, changed", "stˈɒpt, dɪplˈYd, wˈAtɪd, ʧˈAnʤd"],
    ["stopping, changing, refactoring", "stˈɒpɪŋ, ʧˈAnʤɪŋ, ɹiːfˈaktəɹɪŋ"],
  ],
  "compounds as one word": [
    ["WebSocket, follow-up, changelog", "wˌɛbsˈɒkɪt, fˈɒlQˌʌp, ʧˈAnʤlˌɒɡ"],
  ],
  "names it was taught": [
    ["Jarvis and Ultron", "ʤˈɑːvɪs and ˈʌltɹɒn"],
  ],
  "words nobody knows": [
    ["Zylka, café", "<Zylka>, <cafe>"],
    ["npm", "ˌɛnpˌiːˈɛm"],
  ],
};
for (const [topic, lines] of Object.entries(SAID)) {
  test(`says ${topic}`, () => {
    for (const [text, phonemes] of lines) assert.equal(phonemizer.convert(text), phonemes);
  });
}

test("keeps the marks that shape the melody", () => {
  assert.equal(phonemizer.convert("wait. is it up? stop!"), "wˈAt. ɪz ɪt ˌʌp? stˈɒp!");
  assert.equal(phonemizer.convert("..."), "...");
  assert.equal(phonemizer.convert(""), "");
});

test("spells letters with the stress on the last", () => {
  assert.equal(spellOut("gpu"), "ʤˌiːpˌiːjˈuː");
  assert.equal(spellOut("W"), "dˈʌbᵊljuː");
});
