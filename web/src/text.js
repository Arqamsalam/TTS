// Turn raw text into sentences, and sentences into something a voice can say.
const MAX_SENTENCE = 300; // voices rush or cut off on longer inputs

const END = /[.!?…؟۔।]+["'”’»)\]]*(?:\[\d+\])*(?=\s|$)|[。！？]+[”’」』）]*/g;
const ABBREVIATIONS = new Set(("mr mrs ms dr prof sr jr st vs etc e.g i.e fig no vol pp p ed eds cf al approx dept "
  + "inc ltd co corp gen rev hon capt sgt b d c ca r fl").split(" "));
// These often finish a sentence too, so a capital letter after them means a break.
const CAN_END = new Set("etc inc ltd co corp jr sr al".split(" "));

export const clean = (text) => text
  .replace(/[\u00ad\ufeff]/g, "").replace(/[^\P{C}\n\t\u200c\u200d]/gu, "")
  .replace(/\s+/g, " ").trim();

function isRealEnd(text, mark, start, end) {
  if (mark[0] !== ".") return true;
  const following = text.slice(end).trimStart()[0];
  if (!following) return true;
  if (/\p{Ll}/u.test(following)) return false;
  const word = text.slice(0, start).split(/[\s(["“]/).at(-1);
  if (/^\p{Lu}$/u.test(word) && word !== "I") return false; // an initial, as in "J. Smith"
  return !ABBREVIATIONS.has(word.toLowerCase()) || CAN_END.has(word.toLowerCase());
}

const PAUSES = /[,;:،؛] | [–—] |[，、]/g;

/** Cut a stretch of text, given by position, at the last comma-like mark or space that fits. */
function cutSpan(text, start, end, limit) {
  const spans = [];
  while (end - start > limit) {
    const window = text.slice(start, start + limit).replace(/\s/g, " ");
    let cut = Math.max(-1, ...[...window.matchAll(PAUSES)].map((m) => m.index));
    if (cut < limit / 3) cut = window.lastIndexOf(" ");
    cut = cut > 0 ? cut + 1 : limit;
    spans.push([start, start + cut]);
    start += cut;
  }
  spans.push([start, end]);
  return spans.map(([from, to]) => {
    while (from < to && /\s/.test(text[from])) from++;
    while (to > from && /\s/.test(text[to - 1])) to--;
    return [from, to];
  }).filter(([from, to]) => to > from);
}

export const shorten = (text, limit = MAX_SENTENCE) => cutSpan(text, 0, text.length, limit).map(([a, b]) => text.slice(a, b));

/** Where each sentence begins and ends. */
export function sentenceSpans(text) {
  const spans = [];
  let start = 0;
  for (const match of text.matchAll(END)) {
    const end = match.index + match[0].length;
    if (isRealEnd(text, match[0], match.index, end)) {
      spans.push(...cutSpan(text, start, end, MAX_SENTENCE));
      start = end;
    }
  }
  return [...spans, ...cutSpan(text, start, text.length, MAX_SENTENCE)];
}

export function splitSentences(text) {
  text = clean(text);
  return sentenceSpans(text).map(([a, b]) => text.slice(a, b));
}

export const isSpeakable = (text) => /[\p{L}\p{N}]/u.test(text);
export const isRtl = (language) => ["ar", "fa", "he", "ur"].includes(language);

const SCRIPTS = [
  [/\p{Script=Arabic}/gu, ["ar", "fa", "ur"]],
  [/\p{Script=Hebrew}/gu, ["he"]],
  [/\p{Script=Devanagari}/gu, ["hi", "mr", "ne"]],
  [/\p{Script=Cyrillic}/gu, ["ru", "uk", "bg", "sr", "mk", "kk"]],
  [/\p{Script=Greek}/gu, ["el"]],
  [/\p{Script=Hangul}/gu, ["ko"]],
  [/[\p{Script=Hiragana}\p{Script=Katakana}]/gu, ["ja"]],
  [/\p{Script=Han}/gu, ["zh", "ja"]],
];

/** The language to read one sentence in: the text's own, unless the sentence is in another script. */
export function sentenceLanguage(sentence, language) {
  const letters = sentence.match(/\p{L}/gu)?.length ?? 0;
  for (const [script, languages] of SCRIPTS) {
    if ((sentence.match(script)?.length ?? 0) > letters / 2) {
      return languages.includes(language) ? language : languages[0];
    }
  }
  const latin = (sentence.match(/\p{Script=Latin}/gu)?.length ?? 0) > letters / 2;
  return latin && SCRIPTS.some(([, languages]) => languages.includes(language)) ? "en" : language;
}

const SPOKEN_EN = [
  [/\bDr\.(?=\s+[A-Z])/g, "Doctor"], [/\bProf\./g, "Professor"], [/\bMr\./g, "Mister"], [/\bMrs\./g, "Missus"],
  [/\be\.g\.,?/g, "for example,"], [/\bi\.e\.,?/g, "that is,"], [/\bvs\./g, "versus"], [/\betc\./g, "et cetera."],
  [/\s&\s/g, " and "],
];

/** What the voice is given. The page still shows the original sentence. */
export function forSpeech(text, language) {
  text = text.replace(/\[(?:\d+|[a-z]|citation needed|note \d+)\s*\]/g, "")
    .replace(/https?:\/\/(?:www\.)?([^\s/)\]]+)[^\s)\]]*/g, "$1")
    .replace(/[*_#`|~^<>]+/g, " ");
  if (language === "en") for (const [pattern, spoken] of SPOKEN_EN) text = text.replace(pattern, spoken);
  return clean(text);
}
