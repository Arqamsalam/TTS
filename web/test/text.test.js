import assert from "node:assert/strict";
import { test } from "node:test";
import { forSpeech, sentenceLanguage, shorten, splitSentences } from "../src/text.js";
import { spellOut } from "../src/kokoro.js";
import { prepare } from "../src/supertonic.js";

test("abbreviations and initials do not end sentences", () => {
  assert.deepEqual(splitSentences("Dr. Smith met J. Doe at 5 p.m. on Monday. They left, e.g. by bus. Done!"),
    ["Dr. Smith met J. Doe at 5 p.m. on Monday.", "They left, e.g. by bus.", "Done!"]);
  assert.deepEqual(splitSentences('It cost 3.5 million.[12] He said "Stop." Then he (d. 1003) left.'),
    ["It cost 3.5 million.[12]", 'He said "Stop."', "Then he (d. 1003) left."]);
});

test("Arabic and Chinese", () => {
  assert.equal(splitSentences("كيف حالك؟ أنا بخير. شكرا").length, 3);
  assert.deepEqual(splitSentences("你好。今天天气很好！"), ["你好。", "今天天气很好！"]);
});

test("long text is cut without losing words", () => {
  const text = "word, ".repeat(300).trim();
  assert.ok(shorten(text).every((p) => p.length <= 301));
  assert.equal(shorten(text).join(" "), text);
  assert.equal(shorten("x".repeat(1000)).join(""), "x".repeat(1000));
});

test("a sentence in another script is read in its own language", () => {
  assert.equal(sentenceLanguage("قال رسول الله", "en"), "ar");
  assert.equal(sentenceLanguage("یہ اردو ہے", "ur"), "ur");
  assert.equal(sentenceLanguage("Hello there", "ar"), "en");
  assert.equal(sentenceLanguage("Bonjour", "fr"), "fr");
  assert.equal(sentenceLanguage("1984", "ar"), "ar");
});

test("text for speech", () => {
  assert.equal(forSpeech("Dr. Who[3] & co, e.g. https://www.bbc.co.uk/a/b?c=1", "en"), "Doctor Who and co, for example, bbc.co.uk");
  assert.equal(spellOut("In 1984 and 1905, by 2005, it was $3.50 (1,200 of 5-10)."),
    "In 19 84 and 19 oh 5, by 2005, it was 3 dollars and 50 cents «1200 of 5 to 10».");
  assert.equal(spellOut("$2.5 million"), "$2.5 million");
  assert.equal(spellOut("£3 million in the 1990s"), "3 million pounds in the 19 90s");
  assert.equal(prepare("Hi “there” 🎉 [ok]", "en"), '<en>Hi "there" ok.</en>');
});
