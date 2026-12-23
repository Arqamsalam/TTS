// The idea behind the look: every text is a day. It begins at sunrise and ends under the stars,
// and the hills on the horizon are drawn from the text itself.

const SVG = "http://www.w3.org/2000/svg";
export const SKIES = [["dawn", 0.14], ["morning", 0.32], ["noon", 0.54], ["golden", 0.74], ["sunset", 0.9], ["night", Infinity]];
export const PAGES = { dawn: "#fbf0f1", morning: "#f5faea", noon: "#ecfaf6", golden: "#fff6df", sunset: "#ffece6", night: "#07191b" };
export const skyAt = (time) => SKIES.find(([, until]) => time < until)[0];

/** How far along the day it is by the clock: 0 at sunrise, about 0.9 at sunset, then night. */
export function timeNow(date = new Date()) {
  const hour = date.getHours() + date.getMinutes() / 60;
  return hour < 5.5 || hour > 20 ? 0.95 : ((hour - 5.5) / 14.5) * 0.9;
}

const add = (parent, tag, attributes = {}, text = "") => {
  const el = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
  if (text) el.textContent = text;
  parent.append(el);
  return el;
};

const wave = (x, seed) => Math.sin(x / 230 + seed) * 0.55 + Math.sin(x / 410 + seed * 2.3) * 0.75 + Math.sin(x / 120 + seed * 4.1) * 0.12;

/** The hills of the start page. Their contours are lines of `sentences`, flowing on from one to the next. */
export function drawHills(svg, sentences, onPick) {
  const holder = svg.parentElement;
  holder.style.height = "";
  const { clientWidth: width, clientHeight: screen } = holder;
  if (width < 200) return 0; // not laid out yet
  svg.replaceChildren();
  const size = Math.max(18, Math.min(31, width / 48));
  const gap = size * 1.62;
  const swell = Math.min(38, 14 + width / 60);
  const side = Math.max(20, width * 0.045);
  const pen = document.createElement("canvas").getContext("2d");
  pen.font = `${size}px Literata, Georgia, serif`;
  const words = sentences.flatMap((text, i) => text.split(" ").map((word) => ({ word, i })));

  // Fill line after line with as many words as fit, keeping the pieces of each sentence apart.
  const rows = [];
  while (words.length) {
    let room = width - side * 2 - size;
    const row = [];
    do {
      const { word, i } = words.shift();
      room -= pen.measureText(`${word} `).width;
      if (row.at(-1)?.i !== i) row.push({ i, text: "" });
      row.at(-1).text += `${word} `;
    } while (words.length && room > pen.measureText(`${words[0].word} `).width);
    rows.push(row);
  }

  const contour = (base, seed, from, to) => {
    const points = [];
    for (let x = from; x < to + 20; x += 20) points.push(`${Math.min(x, to)} ${(base + wave(x, seed) * swell).toFixed(1)}`);
    return points.join(" L ");
  };
  const front = screen - gap * 3 - swell * 0.7;
  const height = Math.max(screen, front + gap * (rows.length - 0.6) + swell); // the rest is below the fold
  holder.style.height = `${height}px`;
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  const layers = [
    { base: front - gap * 4.1, seed: 5.2, lines: 0 },
    { base: front - gap * 2.85, seed: 1.1, lines: 2 },
    { base: front, seed: 3.4, lines: rows.length },
  ];
  layers.forEach(({ base, seed, lines }, layer) => {
    add(svg, "path", { class: `hill hill-${layer}`, d: `M ${contour(base, seed, 0, width)} L ${width} ${height + 2} L 0 ${height + 2} Z` });
    for (let line = 0; line < lines && rows.length; line++) {
      const id = `contour-${layer}-${line}`;
      add(svg, "path", { id, fill: "none", d: `M ${contour(base + gap * (line + 0.98), seed, side, width - side)}` });
      const path = add(add(svg, "text", { "font-size": size }), "textPath", { href: `#${id}` });
      for (const { i, text } of rows.shift()) {
        const run = add(path, "tspan", {}, text);
        run.dataset.i = i;
        run.addEventListener("click", () => onPick(i));
      }
    }
  });
  return screen;
}

/** The horizon in the player: one hill range per text, as high as its sentences are long. */
export function drawHorizon(svg, lengths, rtl) {
  const { clientWidth: width, clientHeight: height } = svg;
  if (!width || !lengths.length) return;
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  const count = Math.max(8, Math.round(width / 16));
  const peak = Math.max(...lengths.slice(0, 5000));
  const at = (k) => {
    const from = Math.min(lengths.length - 1, Math.floor((k * lengths.length) / count));
    const to = Math.max(from + 1, Math.floor(((k + 1) * lengths.length) / count));
    const part = lengths.slice(from, to);
    return part.reduce((a, b) => a + b, 0) / part.length / peak;
  };
  const raw = Array.from({ length: count + 1 }, (_, k) => at(Math.min(k, count - 1)));
  if (rtl) raw.reverse();
  const range = (scale, floor, shift, spread) => {
    const ys = raw.map((_, k) => {
      let sum = 0, n = 0;
      for (let j = k - spread; j <= k + spread; j++) { sum += raw[(j + shift + raw.length * 4) % raw.length]; n++; }
      return height * (1 - floor - scale * (sum / n) - 0.05 * wave(k * 90, shift + 1));
    });
    const x = (k) => (k * width) / count;
    let d = `M 0 ${ys[0].toFixed(1)}`;
    for (let k = 0; k < count; k++) d += ` Q ${x(k).toFixed(1)} ${ys[k].toFixed(1)} ${x(k + 0.5).toFixed(1)} ${((ys[k] + ys[k + 1]) / 2).toFixed(1)}`;
    return `${d} L ${width} ${ys[count].toFixed(1)}`;
  };
  svg.replaceChildren();
  const close = ` L ${width} ${height + 2} L 0 ${height + 2} Z`;
  add(svg, "path", { class: "hill hill-0", d: range(0.45, 0.3, 9, 3) + close });
  add(svg, "path", { class: "hill hill-1", d: range(0.45, 0.16, 4, 2) + close });
  const line = range(0.55, 0.04, 0, 2);
  add(svg, "path", { class: "hill hill-2", d: line + close });
  const clip = add(add(svg, "clipPath", { id: "walked" }), "rect", { height });
  add(svg, "path", { class: "trail", d: line, "clip-path": "url(#walked)" });
  return (share) => {
    const x = share * width;
    clip.setAttribute("x", rtl ? width - x : 0);
    clip.setAttribute("width", x);
  };
}
