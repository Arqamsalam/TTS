// Makes speech away from the page, so that scrolling and buttons stay smooth.
import * as cpu from "onnxruntime-web/wasm";
import * as kokoro from "./kokoro.js";
import * as supertonic from "./supertonic.js";

const engines = { kokoro, supertonic };
let loaded = null; // only one voice model is kept in memory

function runtime(gpu) {
  if (gpu) {
    return import("onnxruntime-web/webgpu").then((ort) => {
      ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
      return ort;
    });
  }
  cpu.env.wasm.wasmPaths = new URL("./ort/", self.location.href).href;
  // Several threads need an isolated page, which sw.js arranges.
  cpu.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(8, Math.max(1, navigator.hardwareConcurrency - 1)) : 1;
  return cpu;
}

/** Download once, then read from the browser's own storage. */
async function fetchFile(url, report, near) {
  const cache = await caches.open("aloud-voices").catch(() => null);
  const saved = await cache?.match(url).catch(() => null);
  if (saved) return new Uint8Array(await saved.arrayBuffer());
  // This site's own copy first: some offices block the place the voices come from.
  let response = near && await fetch(new URL(`./voices/${url.split("/").at(-1)}`, self.location.href)).catch(() => null);
  if (!response?.ok) response = await fetch(url).catch(() => null);
  if (!response?.ok) throw new Error("The voice could not be downloaded. Check your connection and try again.");
  const length = Number(response.headers.get("content-length"));
  const chunks = [];
  let done = 0;
  for (const reader = response.body.getReader(); ;) {
    const { value, done: finished } = await reader.read();
    if (finished) break;
    chunks.push(value);
    done += value.length;
    report(value.length);
  }
  if (length && !response.headers.get("content-encoding") && done !== length) throw new Error("The voice download was cut short. Try again.");
  const data = new Uint8Array(done);
  let at = 0;
  for (const chunk of chunks) { data.set(chunk, at); at += chunk.length; }
  await cache?.put(url, new Response(data)).catch(() => {}); // no room: it will download again next time
  return data;
}

async function engine(name, gpu) {
  const key = `${name}|${gpu}`;
  if (loaded?.key === key) return loaded.model;
  const old = loaded;
  loaded = null;
  await old?.model.release();
  let bytes = 0;
  const get = (url) => fetchFile(url, (more) => { bytes += more; postMessage({ type: "progress", bytes }); },
    name === "kokoro" && !url.endsWith("/model.onnx"));
  const options = gpu
    ? { executionProviders: ["webgpu"] }
    : { executionProviders: ["wasm"], graphOptimizationLevel: "all" };
  const model = await engines[name].load(await runtime(gpu), get, options, gpu);
  loaded = { key, model };
  return model;
}

/** Cut the silence voices leave at each end, so the gaps between sentences are ours. */
function trim(audio, rate) {
  let start = 0;
  let end = audio.length - 1;
  while (start < end && Math.abs(audio[start]) < 0.004) start++;
  while (end > start && Math.abs(audio[end]) < 0.004) end--;
  if (start >= end) return audio.slice(0, rate / 5);
  return audio.slice(Math.max(0, start - rate * 0.04), end + rate * 0.08);
}

self.onmessage = async ({ data: { id, name, voice, text, language, gpu } }) => {
  try {
    const model = await engine(name, gpu);
    const began = performance.now();
    const raw = await model.speak(text, voice, language);
    const took = (performance.now() - began) / 1000;
    if (!raw.length || raw.some(Number.isNaN)) throw new Error("This voice made no sound on this device. Try another one.");
    const audio = trim(raw, model.rate);
    postMessage({ type: "audio", id, audio, rate: model.rate, speed: raw.length / model.rate / took }, [audio.buffer]);
  } catch (error) {
    console.error(error);
    const known = /^(The voice|This voice)/.test(error.message);
    postMessage({ type: "error", id, message: known ? error.message
      : gpu ? "The graphics chip could not run this voice. Switch that option off and try again."
      : "This device could not run that voice. It may be short of memory. Try one of the device's own voices." });
  }
};
