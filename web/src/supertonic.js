// Supertonic 3: 31 languages. Ported from Supertone's Python package (MIT).
const REPO = "https://huggingface.co/Supertone/supertonic-3/resolve/3cadd1ee6394adea1bd021217a0e650ede09a323";
const RATE = 44100;
const FRAME = 512 * 6; // samples per step of the latent sequence
const CHANNELS = 24 * 6;
const STEPS = 8;
const PACE = 1.05; // the speed Supertone recommends as most natural
export const LANGUAGES = ["en", "ar", "bg", "cs", "da", "de", "el", "es", "et", "fi", "fr", "hi", "hr", "hu", "id",
  "it", "ja", "ko", "lt", "lv", "nl", "pl", "pt", "ro", "ru", "sk", "sl", "sv", "tr", "uk", "vi"];

export function prepare(text, language) {
  text = text.normalize("NFKD")
    .replace(/[\p{Extended_Pictographic}\u{1f1e6}-\u{1f1ff}\u{1f3fb}-\u{1f3ff}\ufe0f]/gu, "")
    .replace(/[–‑—]/g, "-").replace(/[“”]/g, '"').replace(/[‘’´`]/g, "'")
    .replace(/[¯_[\]|/#→←]/g, " ").replace(/[♥☆♡©\\]/g, "")
    .replace(/@/g, " at ")
    .replace(/ (?=[,.!?;:'])/g, "")
    .replace(/(["'])\1+/g, "$1")
    .replace(/\s+/g, " ").trim();
  if (!/[.!?;:,'")\]}…。」』】〉》›»]$/.test(text)) text += ".";
  return `<${language}>${text}</${language}>`;
}

function noise(length) {
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    out[i] = Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
  }
  return out;
}

export async function load(ort, fetchFile, options) {
  const json = async (path) => JSON.parse(new TextDecoder().decode(await fetchFile(`${REPO}/${path}`)));
  const session = async (name) => ort.InferenceSession.create(await fetchFile(`${REPO}/onnx/${name}.onnx`), options);
  const indexer = await json("onnx/unicode_indexer.json");
  // One after another, so that a phone never holds two models in transit.
  const duration = await session("duration_predictor");
  const encoder = await session("text_encoder");
  const estimator = await session("vector_estimator");
  const vocoder = await session("vocoder");
  const sessions = [duration, encoder, estimator, vocoder];
  const styles = {};
  const tensor = (data, dims) => new ort.Tensor("float32", data, dims);

  return {
    rate: RATE,
    release: () => Promise.all(sessions.map((s) => s.release())),
    async speak(text, voice, language) {
      if (!styles[voice]) {
        const saved = await json(`voice_styles/${voice}.json`);
        const read = (s) => tensor(Float32Array.from(s.data.flat(Infinity)), s.dims);
        styles[voice] = { ttl: read(saved.style_ttl), dp: read(saved.style_dp) };
      }
      const style = styles[voice];
      const ids = Array.from(prepare(text, language), (c) => indexer[c.codePointAt(0)] ?? -1).filter((id) => id >= 0);
      const text_ids = new ort.Tensor("int64", BigInt64Array.from(ids, BigInt), [1, ids.length]);
      const text_mask = tensor(new Float32Array(ids.length).fill(1), [1, 1, ids.length]);
      const first = async (s, inputs) => (await s.run(inputs))[s.outputNames[0]];

      const seconds = (await first(duration, { text_ids, text_mask, style_dp: style.dp })).data[0] / PACE;
      const text_emb = await first(encoder, { text_ids, text_mask, style_ttl: style.ttl });
      const frames = Math.max(1, Math.ceil((seconds * RATE) / FRAME));
      const latent_mask = tensor(new Float32Array(frames).fill(1), [1, 1, frames]);
      let latent = tensor(noise(CHANNELS * frames), [1, CHANNELS, frames]);
      for (let step = 0; step < STEPS; step++) {
        latent = await first(estimator, {
          noisy_latent: latent, text_emb, style_ttl: style.ttl, text_mask, latent_mask,
          current_step: tensor([step], [1]), total_step: tensor([STEPS], [1]),
        });
      }
      const audio = (await first(vocoder, { latent })).data;
      return audio.slice(0, Math.floor(seconds * RATE));
    },
  };
}
