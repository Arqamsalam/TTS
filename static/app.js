const $ = (id) => document.getElementById(id);
const AHEAD = 2; // sentences prepared while the current one plays
const CHARS_PER_SECOND = 15;

let voices = [];
let doc = null;
let sentences = []; // { text, block, el }
let current = 0;
let playing = false;
let turn = 0; // goes up whenever what should be playing changes
const clips = new Map(); // "voice|index" -> { promise, abort }
const audio = new Audio();

// --- small helpers ---------------------------------------------------------

const store = {
  get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* full or blocked */ } },
};
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

async function api(path, options = {}) {
  let response;
  try {
    response = await fetch(path, options);
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new Error("Aloud is not answering. Check that it is still running.");
  }
  if (!response.ok) {
    const detail = await response.json().then((b) => b.detail, () => null);
    const error = new Error(typeof detail === "string" ? detail : "Something went wrong. Try again.");
    error.status = response.status;
    throw error;
  }
  return response;
}
const post = (path, body, signal) => api(path, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
});

let noticeTimer;
function notice(message, seconds = 0) {
  clearTimeout(noticeTimer);
  $("notice").textContent = message;
  $("notice").hidden = !message;
  if (seconds) noticeTimer = setTimeout(() => notice(""), seconds * 1000);
}

// --- opening something -----------------------------------------------------

function asLink(text) {
  if (/\s/.test(text)) return null;
  if (/^https?:\/\//i.test(text)) return text;
  return /^[\w-]+(\.[\w-]+)*\.[a-z]{2,}([/?#:]\S*)?$/i.test(text) ? `https://${text}` : null;
}

async function open(request) {
  $("problem").hidden = true;
  $("go").disabled = $("pick").disabled = true;
  $("go").textContent = "Opening…";
  try {
    show(await (await request()).json());
  } catch (error) {
    showStart();
    $("problem").textContent = error.message;
    $("problem").hidden = false;
  } finally {
    $("go").disabled = $("pick").disabled = false;
    $("go").textContent = "Listen";
  }
}

function openFile(file) {
  if (!file) return;
  const body = new FormData();
  body.append("file", file);
  open(() => api("/api/extract/file", { method: "POST", body }));
}

$("form").addEventListener("submit", (event) => {
  event.preventDefault();
  const text = $("input").value.trim();
  if (!text) return $("input").focus();
  const url = asLink(text);
  open(() => (url ? post("/api/extract/url", { url }) : post("/api/extract/text", { text })));
});
$("input").addEventListener("keydown", (event) => {
  const send = event.key === "Enter" && (event.ctrlKey || event.metaKey || asLink($("input").value.trim()));
  if (send && !event.isComposing) { event.preventDefault(); $("form").requestSubmit(); }
});
$("pick").addEventListener("click", () => $("file").click());
$("file").addEventListener("change", () => { openFile($("file").files[0]); $("file").value = ""; });

let dragDepth = 0;
const hasFile = (event) => event.dataTransfer?.types.includes("Files");
addEventListener("dragenter", (e) => { if (hasFile(e)) { dragDepth++; $("drop").hidden = false; } });
addEventListener("dragleave", (e) => { if (hasFile(e) && --dragDepth <= 0) { dragDepth = 0; $("drop").hidden = true; } });
addEventListener("dragover", (e) => { if (hasFile(e)) e.preventDefault(); });
addEventListener("drop", (e) => {
  if (!hasFile(e)) return;
  e.preventDefault();
  dragDepth = 0;
  $("drop").hidden = true;
  openFile(e.dataTransfer.files[0]);
});

// --- the page being read ---------------------------------------------------

function showStart() {
  pause();
  $("reader").hidden = $("player").hidden = $("new").hidden = true;
  $("start").hidden = false;
  document.title = "Aloud";
  const saved = store.get("last");
  $("resume").hidden = !saved;
  if (saved) $("resume").textContent = `Continue: ${saved.doc.title}`;
}

function show(opened, position = 0) {
  pause();
  forgetClips();
  doc = opened;
  sentences = [];
  const article = $("article");
  article.replaceChildren();
  article.lang = doc.language;
  article.dir = doc.rtl ? "rtl" : "ltr";

  const make = (tag, className, text) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    return el;
  };
  if (doc.show_title) article.append(make("h1", "", doc.title));
  const tags = { heading: "h2", paragraph: "p", item: "p", quote: "blockquote" };
  doc.blocks.forEach((block, b) => {
    const el = make(block.is_title ? "h1" : tags[block.type], block.type === "item" ? "item" : "");
    el.dir = "auto";
    block.sentences.forEach((text) => {
      const span = make("span", "s", text);
      span.dataset.i = sentences.length;
      sentences.push({ text, block: b, el: span });
      el.append(span, " ");
    });
    article.append(el);
  });
  if (/^https?:/.test(doc.source)) {
    const link = make("a", "", new URL(doc.source).hostname);
    Object.assign(link, { href: doc.source, target: "_blank", rel: "noreferrer" });
    const line = make("p", "source");
    line.append(link);
    (article.querySelector("h1") ?? { after: (el) => article.prepend(el) }).after(line);
  }

  $("start").hidden = true;
  $("reader").hidden = $("player").hidden = $("new").hidden = false;
  document.title = `${doc.title} – Aloud`;
  scrollTo(0, 0);
  notice("");
  chooseLanguage(doc.language);
  current = Math.min(position, sentences.length - 1);
  store.set("last", { doc, position: current });
  mark(position > 0);
  prepare(current);
}

$("article").addEventListener("click", (event) => {
  const span = event.target.closest(".s");
  if (span && !String(getSelection())) play(Number(span.dataset.i));
});
$("home").addEventListener("click", showStart);
$("new").addEventListener("click", () => { showStart(); $("input").value = ""; $("input").focus(); });
$("resume").addEventListener("click", () => {
  const saved = store.get("last");
  show(saved.doc, store.get("position") ?? 0);
});

function mark(scroll = true) {
  document.querySelector(".s.on")?.classList.remove("on");
  const { el } = sentences[current];
  el.classList.add("on");
  store.set("position", current);
  if (scroll) {
    const box = el.getBoundingClientRect();
    const floor = innerHeight - $("player").offsetHeight;
    if (box.top < 60 || box.bottom > floor - 40) {
      const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
      scrollTo({ top: scrollY + box.top - floor * 0.3, behavior: calm ? "auto" : "smooth" });
    }
  }
  const strip = $("strip");
  strip.setAttribute("aria-valuemax", sentences.length);
  strip.setAttribute("aria-valuenow", current + 1);
  strip.setAttribute("aria-valuetext", `Sentence ${current + 1} of ${sentences.length}`);
  drawStrip();
  showTimeLeft();
}

function showTimeLeft() {
  const chars = sentences.slice(current).reduce((sum, s) => sum + s.text.length, 0);
  const minutes = chars / CHARS_PER_SECOND / 60 / Number($("speed").value);
  $("left").textContent = minutes < 1 ? "Under a minute left"
    : minutes < 60 ? `About ${Math.round(minutes)} min left`
    : `About ${Math.floor(minutes / 60)} h ${Math.round(minutes % 60)} min left`;
}

// --- the strip: one bar per sentence, as tall as the sentence is long ---------

function drawStrip() {
  const canvas = $("strip");
  const { clientWidth: width, clientHeight: height } = canvas;
  if (!width || !sentences.length) return;
  const scale = devicePixelRatio || 1;
  canvas.width = width * scale;
  canvas.height = height * scale;
  const g = canvas.getContext("2d");
  g.scale(scale, scale);
  const style = getComputedStyle(canvas);
  const probe = (name) => { canvas.style.color = `var(${name})`; const c = style.color; canvas.style.color = ""; return c; };
  const [heard, ahead] = [probe("--blue"), probe("--line")];
  const bars = Math.min(sentences.length, Math.floor(width / 5));
  const step = width / bars;
  const peak = Math.max(...sentences.map((s) => s.text.length).slice(0, 5000));
  const now = Math.floor((current * bars) / sentences.length);
  for (let b = 0; b < bars; b++) {
    const from = Math.floor((b * sentences.length) / bars);
    const to = Math.max(from + 1, Math.floor(((b + 1) * sentences.length) / bars));
    let longest = 0;
    for (let i = from; i < to; i++) longest = Math.max(longest, sentences[i].text.length);
    const tall = Math.max(b === now ? 14 : 5, Math.min(1, longest / peak) * height);
    g.fillStyle = b <= now ? heard : ahead;
    g.globalAlpha = b < now ? 0.45 : 1;
    g.fillRect(doc.rtl ? width - (b + 1) * step : b * step, (height - tall) / 2, Math.max(1, step - 2), tall);
  }
}
new ResizeObserver(drawStrip).observe($("strip"));
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", drawStrip);

$("strip").addEventListener("click", (event) => {
  const box = $("strip").getBoundingClientRect();
  let share = (event.clientX - box.left) / box.width;
  if (doc.rtl) share = 1 - share;
  go(Math.floor(share * sentences.length));
});
$("strip").addEventListener("keydown", (event) => {
  const moves = { ArrowRight: doc.rtl ? -1 : 1, ArrowLeft: doc.rtl ? 1 : -1, ArrowUp: 1, ArrowDown: -1, PageUp: 10, PageDown: -10 };
  const target = event.key === "Home" ? 0 : event.key === "End" ? sentences.length - 1
    : event.key in moves ? current + moves[event.key] : null;
  if (target === null) return;
  event.preventDefault();
  event.stopPropagation();
  go(target);
});

// --- playing ---------------------------------------------------------------

const voice = () => $("voice").value;

function clip(index) {
  const key = `${voice()}|${index}`;
  if (!clips.has(key)) {
    const abort = new AbortController();
    const promise = post("/api/speak", { text: sentences[index].text, voice: voice() }, abort.signal)
      .then(async (response) => ({
        url: URL.createObjectURL(await response.blob()),
        swapped: response.headers.get("X-Voice-Used") !== key.slice(0, key.lastIndexOf("|")),
      }));
    promise.catch(() => clips.delete(key)); // so that it can be tried again
    clips.set(key, { promise, abort });
  }
  return clips.get(key).promise;
}

function drop(key) {
  const { promise, abort } = clips.get(key);
  clips.delete(key);
  abort.abort();
  promise.then(({ url }) => URL.revokeObjectURL(url), () => {});
}
const forgetClips = () => [...clips.keys()].forEach(drop);

function prepare(index) {
  if (!voice()) return;
  const wanted = new Set();
  for (let i = index; i <= Math.min(index + AHEAD, sentences.length - 1); i++) wanted.add(`${voice()}|${i}`);
  for (const key of clips.keys()) if (!wanted.has(key)) drop(key);
  for (const key of wanted) clip(Number(key.slice(key.lastIndexOf("|") + 1))).catch(() => {});
}

function setPlaying(on) {
  playing = on;
  $("player").classList.toggle("playing", on);
  $("play").setAttribute("aria-label", on ? "Pause" : "Play");
  if ("mediaSession" in navigator) navigator.mediaSession.playbackState = on ? "playing" : "paused";
}

function pause() {
  turn++;
  audio.pause();
  setPlaying(false);
  $("player").classList.remove("waiting");
}

// Resolves when the clip has finished, or when something else has taken over.
function playClip(url, mine) {
  return new Promise((done, fail) => {
    audio.onended = done;
    audio.onerror = () => (mine === turn ? fail(new Error("That sentence could not be played.")) : done());
    audio.onpause = () => { if (mine !== turn) done(); };
    audio.src = url;
    audio.preservesPitch = true;
    audio.playbackRate = Number($("speed").value);
    audio.play().catch((error) => (mine === turn ? fail(error) : done()));
  });
}

async function play(index) {
  if (!voice()) return notice("No voices are available. Check your connection and reload the page.");
  audio.pause();
  const mine = ++turn;
  current = Math.max(0, Math.min(index, sentences.length - 1));
  setPlaying(true);
  notice("");
  let missed = 0;
  try {
    while (true) {
      mark();
      prepare(current);
      const slow = setTimeout(() => mine === turn && showWaiting(mine), 350);
      let ready = null;
      try {
        ready = await clip(current);
      } catch (error) {
        if (mine !== turn) return;
        if (error.status !== 422) throw error;
        // One line in another script should not stop the whole text.
        sentences[current].el.classList.add("missed");
        notice(`${error.message} Unread sentences are underlined.`);
        if (++missed >= 5) throw error;
      } finally {
        clearTimeout(slow);
      }
      if (mine !== turn) return;
      $("player").classList.remove("waiting");
      if (ready) {
        missed = 0;
        if (ready.swapped) notice("Microsoft's voices are not answering, so Heart is reading for now.");
        await playClip(ready.url, mine);
        if (mine !== turn) return;
      }
      if (current === sentences.length - 1) { setPlaying(false); return; }
      const newBlock = sentences[current].block !== sentences[current + 1].block;
      await wait((newBlock ? 450 : 130) / Number($("speed").value));
      if (mine !== turn) return;
      current++;
    }
  } catch (error) {
    if (mine !== turn) return;
    pause();
    notice(error.name === "NotAllowedError" ? "Press play to start." : error.message);
  }
}

async function showWaiting(mine) {
  $("player").classList.add("waiting");
  while (mine === turn && $("player").classList.contains("waiting") && voice().startsWith("kokoro:")) {
    const status = await api("/api/status").then((r) => r.json(), () => null);
    if (mine !== turn || !$("player").classList.contains("waiting")) return;
    if (status?.kokoro !== "downloading") return notice("");
    notice(`Getting the voice ready, first time only: ${Math.round(status.progress * 100)}%`);
    await wait(1000);
    if (mine === turn && !$("player").classList.contains("waiting")) notice("");
  }
}

function go(index) {
  index = Math.max(0, Math.min(index, sentences.length - 1));
  if (playing) return play(index);
  turn++;
  current = index;
  mark();
  prepare(current);
}

function toggle() {
  if (playing) return pause();
  play(current);
}

$("play").addEventListener("click", toggle);
$("back").addEventListener("click", () => go(current - 1));
$("next").addEventListener("click", () => go(current + 1));
addEventListener("keydown", (event) => {
  if ($("player").hidden || event.target.closest("select, textarea, input, button, a") || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key === " ") { event.preventDefault(); toggle(); }
  if (event.key === "ArrowRight") go(current + 1);
  if (event.key === "ArrowLeft") go(current - 1);
});
if ("mediaSession" in navigator) {
  const on = (name, action) => navigator.mediaSession.setActionHandler(name, action);
  on("play", () => play(current));
  on("pause", pause);
  on("previoustrack", () => go(current - 1));
  on("nexttrack", () => go(current + 1));
}

// --- voice, language and speed ---------------------------------------------

// Where a language has many accents, the one to start with. English starts with Kokoro.
const USUAL = { ar: "ar-EG", es: "es-ES", fr: "fr-FR", de: "de-DE", pt: "pt-BR", zh: "zh-CN", nl: "nl-NL", bn: "bn-BD", ta: "ta-IN", ur: "ur-PK", sw: "sw-KE" };
const languageOf = (v) => v.locale.split("-")[0];
const named = (type, code) => {
  try { return new Intl.DisplayNames(["en"], { type }).of(code) ?? code; } catch { return code; }
};

function chooseLanguage(code) {
  if (!voices.some((v) => languageOf(v) === code)) {
    notice(`There is no voice for ${named("language", code)}, so an English one is chosen.`);
    code = "en";
  }
  $("language").value = code;
  listVoices();
}

function listVoices() {
  const code = $("language").value;
  const groups = new Map();
  for (const v of voices.filter((x) => languageOf(x) === code)) {
    const region = named("region", v.locale.split("-").findLast((p) => /^([A-Z]{2}|\d{3})$/.test(p)) ?? "");
    const label = v.engine === "kokoro" ? "On this computer" : region;
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(new Option(v.engine === "kokoro" ? `${v.name}, ${v.locale === "en-GB" ? "British" : "American"}` : v.name, v.id));
  }
  $("voice").replaceChildren(...[...groups].map(([label, options]) => {
    const group = document.createElement("optgroup");
    group.label = label;
    group.append(...options);
    return group;
  }));
  const liked = store.get("voices")?.[code];
  const usual = voices.find((v) => v.locale === USUAL[code] && v.gender === "female" && v.engine === "edge");
  if (usual) $("voice").value = usual.id;
  if (liked && voices.some((v) => v.id === liked)) $("voice").value = liked;
  showPrivacy();
}

function showPrivacy() {
  $("privacy").textContent = !voice() ? "" : voice().startsWith("kokoro:")
    ? "This voice runs on this computer. Your text stays here."
    : "This voice is made online, so your text is sent to Microsoft.";
}

function voiceChanged() {
  showPrivacy();
  forgetClips();
  document.querySelectorAll(".missed").forEach((el) => el.classList.remove("missed"));
  notice("");
  if (playing) play(current);
  else go(current);
}
$("language").addEventListener("change", () => { listVoices(); voiceChanged(); });
$("voice").addEventListener("change", () => {
  store.set("voices", { ...store.get("voices"), [$("language").value]: voice() });
  voiceChanged();
});
$("speed").addEventListener("change", () => {
  audio.playbackRate = Number($("speed").value);
  store.set("speed", $("speed").value);
  showTimeLeft();
});

// --- saving an MP3 -----------------------------------------------------------

let saving = null;
$("save").addEventListener("click", async () => {
  const button = $("save");
  if (saving) {
    api(`/api/export/${saving}`, { method: "DELETE" }).catch(() => {});
    return;
  }
  button.disabled = true;
  try {
    const body = { title: doc.title, voice: voice(), blocks: doc.blocks.map((b) => b.sentences) };
    const { id } = await (await post("/api/export", body)).json();
    saving = id;
    button.disabled = false;
    let job;
    do {
      await wait(700);
      job = await (await api(`/api/export/${id}`)).json();
      button.textContent = `Cancel MP3 (${Math.floor((job.done / job.total) * 100)}%)`;
    } while (job.state === "working");
    if (job.state === "failed") throw new Error(job.error);
    if (job.state === "ready") {
      const link = document.createElement("a");
      link.href = `/api/export/${id}/file`;
      link.download = job.name;
      link.click();
      notice(job.skipped
        ? `MP3 saved. ${job.skipped} of ${job.total} sentences were left out because this voice cannot read them.`
        : "MP3 saved.", job.skipped ? 0 : 5);
    }
  } catch (error) {
    notice(error.message);
  } finally {
    saving = null;
    button.disabled = false;
    button.textContent = "Save as MP3";
  }
});

// --- start -------------------------------------------------------------------

$("speed").value = store.get("speed") ?? "1";
showStart();
$("go").disabled = $("pick").disabled = $("resume").disabled = true;
try {
  voices = await (await api("/api/voices")).json();
  const codes = [...new Set(voices.map(languageOf))];
  $("language").replaceChildren(...codes
    .map((code) => new Option(named("language", code), code))
    .sort((a, b) => a.text.localeCompare(b.text)));
} catch (error) {
  $("problem").textContent = error.message;
  $("problem").hidden = false;
}
$("go").disabled = $("pick").disabled = $("resume").disabled = false;
