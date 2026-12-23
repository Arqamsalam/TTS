// Three kinds of voice: Kokoro and Supertonic run in this browser, and the device brings its own.
import { LANGUAGES } from "./supertonic.js";
import { forSpeech, isSpeakable, sentenceLanguage, shorten } from "./text.js";

const KOKORO = { af_heart: "Heart", af_bella: "Bella", af_nicole: "Nicole (whisper)", am_michael: "Michael", am_fenrir: "Fenrir",
  am_puck: "Puck", bf_emma: "Emma", bm_george: "George", bm_fable: "Fable" };
const SIZE = { kokoro: 93e6, supertonic: 399e6 };
const GPU_SIZE = { kokoro: 326e6, supertonic: 399e6 };
export const GROUPS = {
  kokoro: "Kokoro, natural (93 MB, once)",
  supertonic: "Supertonic, natural (400 MB, once)",
  device: "This device, instant",
};

export class UnsupportedText extends Error {}

const deviceVoices = () => globalThis.speechSynthesis?.getVoices() ?? [];

/** Every voice for a language. */
export function voicesFor(language) {
  const list = [];
  if (language === "en") {
    for (const [key, name] of Object.entries(KOKORO)) {
      list.push({ id: `kokoro:${key}`, engine: "kokoro", name: `${name}, ${key[0] === "b" ? "British" : "American"}` });
    }
  }
  if (LANGUAGES.includes(language)) {
    for (const key of ["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"]) {
      list.push({ id: `supertonic:${key}`, engine: "supertonic", name: `${key[0] === "F" ? "Woman" : "Man"} ${key[1]}` });
    }
  }
  for (const v of deviceVoices().filter((x) => codeOf(x) === language).sort((a, b) => quality(b) - quality(a))) {
    list.push({ id: `device:${v.voiceURI}`, engine: "device", name: v.localService ? v.name : `${v.name} (online)`, online: !v.localService });
  }
  return list;
}
const codeOf = (v) => v.lang.split(/[-_]/)[0].toLowerCase();
const quality = (v) => /natural|neural|premium|enhanced|siri|google/i.test(v.name) + v.default * 0.5;

export const languages = () => [...new Set([...LANGUAGES, ...deviceVoices().map(codeOf)])];

/** What to start with: nothing large is downloaded on a phone, or for a language the device already speaks. */
export function usualVoice(language, list) {
  const small = matchMedia("(pointer: coarse)").matches && Math.min(screen.width, screen.height) < 820;
  const device = list.find((v) => v.engine === "device" && !v.online); // never send text out unasked
  if (language === "en" && !small) return list[0];
  return device ?? list[0];
}

// --- the worker, given one sentence at a time so that newer wishes can overtake ----------

let worker = null;
let busy = null;
const queue = [];
let lastId = 0;
export const events = { progress: () => {}, speed: () => {} };

function next() {
  if (busy || !queue.length) return;
  queue.sort((a, b) => a.priority - b.priority || a.job.id - b.job.id);
  busy = queue.shift();
  worker ??= startWorker();
  worker.postMessage(busy.job);
}

function startWorker() {
  const w = new Worker(new URL("./worker.js", document.baseURI), { type: "module" });
  w.onmessage = ({ data }) => {
    if (data.type === "progress") {
      const total = (busy?.job.gpu ? GPU_SIZE : SIZE)[busy?.job.name];
      return events.progress(Math.min(99, Math.floor((data.bytes / total) * 100)), data.bytes);
    }
    const { resolve, reject, job } = busy;
    busy = null;
    if (data.type === "audio") {
      events.speed(data.speed, job.name);
      resolve(data);
    } else reject(new Error(data.message));
    next();
  };
  w.onerror = () => {
    w.terminate();
    worker = null;
    const failed = busy;
    busy = null;
    failed?.reject(new Error("This device could not run that voice. Try one of the device's own voices."));
    next();
  };
  return w;
}

/** Resolves to { audio, rate }. Lower priority numbers go first. */
export function synthesize(voiceId, sentence, language, { gpu = false, priority = 0, signal } = {}) {
  const [name, voice] = voiceId.split(":");
  const spokenIn = sentenceLanguage(sentence, language);
  const supported = name === "kokoro" ? spokenIn === "en" : LANGUAGES.includes(spokenIn);
  const text = forSpeech(sentence, spokenIn);
  return new Promise((resolve, reject) => {
    if (!supported) {
      return reject(new UnsupportedText(name === "kokoro"
        ? "Kokoro only reads English. A Supertonic voice can read both."
        : "This voice cannot read that language."));
    }
    if (!isSpeakable(text)) return resolve({ audio: new Float32Array(4800), rate: 24000 });
    const entry = { priority, resolve, reject, job: { id: ++lastId, name, voice, text, language: spokenIn, gpu } };
    queue.push(entry);
    signal?.addEventListener("abort", () => {
      const at = queue.indexOf(entry);
      if (at >= 0) queue.splice(at, 1);
      reject(new DOMException("Cancelled", "AbortError"));
    });
    next();
  });
}

/** Speak with the device's own voice. Resolves when finished or stopped. */
export async function speakOnDevice(voiceId, sentence, language, rate, stillWanted) {
  const all = deviceVoices();
  const chosen = all.find((v) => `device:${v.voiceURI}` === voiceId);
  const spokenIn = sentenceLanguage(sentence, language);
  const voice = !chosen || codeOf(chosen) === spokenIn ? chosen : all.find((v) => codeOf(v) === spokenIn);
  if (!voice) throw new UnsupportedText("This device has no voice for some of these sentences.");
  // Some browsers go silent on anything longer than about fifteen seconds.
  for (const part of shorten(forSpeech(sentence, spokenIn), 180)) {
    if (!stillWanted()) return;
    await new Promise((resolve, reject) => {
      const utterance = new SpeechSynthesisUtterance(part);
      Object.assign(utterance, { voice, lang: voice.lang, rate });
      utterance.onend = resolve;
      utterance.onerror = ({ error }) => (["canceled", "interrupted"].includes(error) ? resolve()
        : error === "not-allowed" ? reject(new DOMException("", "NotAllowedError"))
        : reject(new Error("This device's voice stopped working. Try another voice.")));
      speechSynthesis.speak(utterance);
      speakOnDevice.current = utterance; // or some browsers forget it before it ends
    });
  }
}
export const stopDevice = () => globalThis.speechSynthesis?.cancel();
