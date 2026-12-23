// Kokoro 82M: English text to sounds, sounds to audio.
import { phonemize } from "phonemizer";

const REPO = "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231";
const MAX_TOKENS = 510;
const rate = 24000;


// Kokoro reads digits badly in a few common shapes, so spell those out first.
export function spellOut(text) {
  return text
    .replace(/[‘’]/g, "'").replace(/[“”«»]/g, '"').replace(/\(/g, "«").replace(/\)/g, "»")
    .replace(/(?<=[$£€][\d,]*\d),(?=\d{3})/g, "")
    .replace(/([$£€])(\d+)(?:\.(\d\d))?(?!\d|\.\d)( (?:hundred|thousand|million|billion|trillion))?/g, (_, sign, whole, part, scale) => {
      const [one, many, small] = { $: ["dollar", "dollars", "cents"], "£": ["pound", "pounds", "pence"], "€": ["euro", "euros", "cents"] }[sign];
      const main = `${whole}${scale ?? ""} ${whole === "1" && !scale ? one : many}`;
      return part && part !== "00" ? `${main} and ${Number(part)} ${small}` : main;
    })
    .replace(/(?<![\d.$£€])(1[1-9]|20)(\d\d)(s?)(?![\d.]\d|\d)/g, (year, a, b, s) => {
      if (a === "20" && b < "10") return year;
      if (b === "00") return `${a} hundred${s}`;
      return `${a} ${b < "10" ? `oh ${Number(b)}` : b}${s}`;
    })
    .replace(/(?<=\d),(?=\d{3})/g, "")
    .replace(/(\d)\s*[–-]\s*(?=\d)/g, "$1 to ");
}

const MARKS = ';:,.!?¡¿—…"«»“”';
const MARK_RUN = new RegExp(`(\\s*[${MARKS}]+\\s*)`);

export async function toPhonemes(text, british) {
  // The phonemizer throws punctuation away, but Kokoro needs it for its pauses.
  const parts = await Promise.all(spellOut(text).split(MARK_RUN).map(async (part, i) =>
    i % 2 || !part.trim() ? part : (await phonemize(part, british ? "en" : "en-us")).join(" ")));
  let sounds = parts.join("")
    .replace(/ʲ/g, "j").replace(/r/g, "ɹ").replace(/x/g, "k").replace(/ɬ/g, "l")
    .replace(/(?<=[a-zɹː])(?=hˈʌndɹɪd)/g, " ")
    .replace(/ z(?=[;:,.!?¡¿—…"«»“” ]|$)/g, "z");
  if (!british) sounds = sounds.replace(/(?<=nˈaɪn)ti(?!ː)/g, "di");
  return sounds.trim();
}

export async function load(ort, fetchFile, options, gpu) {
  const [model, tokenizer] = await Promise.all([
    fetchFile(`${REPO}/onnx/${gpu ? "model" : "model_quantized"}.onnx`), fetchFile(`${REPO}/tokenizer.json`),
  ]);
  const vocab = JSON.parse(new TextDecoder().decode(tokenizer)).model.vocab;
  const session = await ort.InferenceSession.create(model, options);
  const styles = {};

  return {
    rate,
    release: () => session.release(),
    async speak(text, voice) {
      styles[voice] ??= new Float32Array((await fetchFile(`${REPO}/voices/${voice}.bin`)).slice().buffer);
      const ids = [...await toPhonemes(text, voice[0] === "b")].map((c) => vocab[c]).filter((id) => id !== undefined);
      if (!ids.length) return new Float32Array(rate / 5);
      const pieces = [];
      for (let start = 0; start < ids.length;) {
        let end = Math.min(start + MAX_TOKENS, ids.length);
        if (end < ids.length) { // cut at a space rather than inside a word
          const space = ids.lastIndexOf(vocab[" "], end);
          if (space > start) end = space;
        }
        const piece = ids.slice(start, end);
        const row = Math.min(piece.length, MAX_TOKENS) - 1;
        const output = await session.run({
          input_ids: new ort.Tensor("int64", BigInt64Array.from([0, ...piece, 0], BigInt), [1, piece.length + 2]),
          style: new ort.Tensor("float32", styles[voice].slice(row * 256, (row + 1) * 256), [1, 256]),
          speed: new ort.Tensor("float32", [1], [1]),
        });
        pieces.push(output[session.outputNames[0]].data);
        start = end;
      }
      return join(pieces);
    },
  };
}

function join(pieces) {
  if (pieces.length === 1) return pieces[0];
  const all = new Float32Array(pieces.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const piece of pieces) { all.set(piece, at); at += piece.length; }
  return all;
}
