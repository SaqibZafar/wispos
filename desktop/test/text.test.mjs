import assert from "node:assert/strict";
import { test } from "node:test";
import { finished, readable, sentences } from "../src/voice/text.mjs";

const SAID = {
  "numbers and units": [
    ["The CPU is at 92%, and the API used 3.5GB of RAM.", "The CPU is at ninety two percent, and the API used three point five gigabytes of RAM."],
    ["The 1st, 2nd, 3rd and 21st of 100,000,000 rows.", "The first, second, third and twenty first of one hundred million rows."],
    ["It took 2h 15m 30s, then 450ms, and 1 s.", "It took two hours fifteen minutes thirty seconds, then four hundred and fifty milliseconds, and one second."],
    ["Increase of 5-10% (roughly), from 3–4 days to 2.", "Increase of five to ten percent, roughly, from three to four days to two."],
    ["5/8 tests passed, 1/2 failed, 24/7 support.", "five out of eight tests passed, one half failed, twenty four seven support."],
    ["-5°C today, ~20 people, <= 3 left.", "minus five degrees Celsius today, about twenty people, at most three left."],
    ["Phone 03001234567 and code 007.", "Phone zero three zero zero one two three four five six seven and code zero oh seven."],
    ["A 5-minute, 3-step plan. Score 3:1.", "A five minute, three step plan. Score three to one."],
  ],
  money: [
    ["We spent £1,234.50 this month, up from $900 and €12.5k.", "We spent one thousand two hundred and thirty four pounds fifty this month, up from nine hundred dollars and twelve point five thousand euros."],
    ["That is $0.05 per call, about $2.4 million a year.", "That is five cents per call, about two point four million dollars a year."],
    ["PKR 45,000 was paid; Rs. 500 is due.", "forty five thousand rupees was paid; five hundred rupees is due."],
    ["It costs $5/month, £10-20/user, or -$3.50.", "It costs five dollars per month, ten to twenty pounds per user, or minus three dollars fifty."],
  ],
  "dates and times": [
    ["The meeting is on 2026-12-24 at 10:30, not 24/12/2026 at 09:05.", "The meeting is on the twenty fourth of December twenty twenty six at ten thirty, not the twenty fourth of December twenty twenty six at nine oh five."],
    ["See you on December 24, 2026 at 5pm, or 3 Jan at 10:30 am.", "See you on December the twenty fourth, twenty twenty six at five PM, or the third of January at ten thirty AM."],
    ["In 2026 we shipped 2048 tokens. Since 2005, 1500 users joined.", "In twenty twenty six we shipped two thousand and forty eight tokens. Since two thousand and five, one thousand five hundred users joined."],
    ["The call is 10:30-11:00. Then we ship at 9 a.m. We rest.", "The call is ten thirty to eleven o'clock. Then we ship at nine AM. We rest."],
    ["The 1990s were fine. He is in his 20s.", "The nineteen nineties were fine. He is in his twenties."],
  ],
  "short forms": [
    ["Issue #42 is blocked, e.g. by the CI/CD job, i.e. the build.", "Issue number forty two is blocked, for example, by the CI CD job, that is, the build."],
    ["Dr. Smith met Mr. Jones vs. Mrs. Brown etc.", "Doctor Smith met Mister Jones versus Missus Brown et cetera."],
    ["J. R. Smith works at Acme Inc. It is fine.", "J R Smith works at Acme Incorporated. It is fine."],
    ["U.S. sales rose 3x in the U.K. at 9 a.m. sharp.", "US sales rose three times in the UK at nine AM sharp."],
  ],
  "names from computing": [
    ["Version v2.5.1 runs at 127.0.0.1:3100.", "version two point five point one runs at one hundred and twenty seven dot zero dot zero dot one three thousand one hundred."],
    ["Commit 957e445b02 fixed HTTP 404 and error 500.", "Commit nine five seven E fixed HTTP four oh four and error five hundred."],
    ["Open https://github.com/wispos/app/pull/12 or mail ops@wispos.com.", "Open github dot com or mail ops at wispos dot com."],
    ["Edit main.js, Node.js, C# and C++ too.", "Edit main dot js, Node JS, C sharp and C plus plus too."],
    ["GPT-4o, S3, UTF-8 and the user_id field.", "GPT four o, S three, UTF eight and the user id field."],
  ],
  "marks nobody says": [
    ["**Bold** _text_ with `code` → done ✅ 🎉", "Bold text with code to done"],
    ["He said \"stop\" - then left... and came back.", "He said stop, then left, and came back."],
    ["Is it ready?! Yes!! Well… no.", "Is it ready? Yes! Well, no."],
    ["Agents' work isn't finished. It's the agent's turn.", "Agents' work isn't finished. It's the agent's turn."],
  ],
};
for (const [topic, lines] of Object.entries(SAID)) {
  test(`reads ${topic} aloud`, () => {
    for (const [written, said] of lines) assert.equal(readable(written), said);
  });
}

test("leaves no digit or symbol behind, whatever it gets", () => {
  for (const text of ["1.2.3.4.5", "12/25/2026 or 2026-13-45.", "£€$", "a_b\\c|d", "3e8 0x1F 1,2,3", "٣ ½ ²", "((((", "::: 5:75 :::"]) {
    assert.doesNotMatch(readable(text), /[0-9£€$%\\/_|*#(){}[\]]/, text);
  }
});

test("splits sentences and drops what has no words", () => {
  assert.deepEqual(sentences(readable("- one\n- two\n---\nThree! 🎉")), ["one.", "two.", "Three!"]);
});

test("holds back the sentence that is still arriving", () => {
  assert.deepEqual(finished("Hello there. How are"), ["Hello there.", " How are"]);
  assert.deepEqual(finished("Ask Dr. Smith. Then"), ["Ask Dr. Smith.", " Then"]);
  assert.deepEqual(finished("It costs 2."), ["", "It costs 2."]);
});
