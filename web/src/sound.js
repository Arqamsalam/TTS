// Turn raw samples into files.
const toInt16 = (audio) => Int16Array.from(audio, (v) => Math.max(-1, Math.min(1, v)) * 32767);

export function wav(audio, rate) {
  const header = new DataView(new ArrayBuffer(44));
  const ascii = (at, text) => [...text].forEach((c, i) => header.setUint8(at + i, c.charCodeAt(0)));
  const size = audio.length * 2;
  ascii(0, "RIFF"); header.setUint32(4, 36 + size, true); ascii(8, "WAVEfmt ");
  header.setUint32(16, 16, true); header.setUint16(20, 1, true); header.setUint16(22, 1, true);
  header.setUint32(24, rate, true); header.setUint32(28, rate * 2, true);
  header.setUint16(32, 2, true); header.setUint16(34, 16, true);
  ascii(36, "data"); header.setUint32(40, size, true);
  return new Blob([header, toInt16(audio)], { type: "audio/wav" });
}

export async function mp3Writer(rate) {
  const { Mp3Encoder } = await import("@breezystack/lamejs");
  const encoder = new Mp3Encoder(1, rate, rate > 32000 ? 96 : 64);
  const parts = [];
  const add = (bytes) => { if (bytes.length) parts.push(new Uint8Array(bytes)); };
  return {
    write(audio) {
      const samples = toInt16(audio);
      for (let i = 0; i < samples.length; i += 1152) add(encoder.encodeBuffer(samples.subarray(i, i + 1152)));
    },
    silence(seconds) { this.write(new Float32Array(Math.round(rate * seconds))); },
    finish() { add(encoder.flush()); return new Blob(parts, { type: "audio/mpeg" }); },
  };
}
