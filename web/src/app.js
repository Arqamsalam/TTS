import { ExtractError, fetchPage, fromFile, fromHtml, fromText } from "./extract.js";
import { mp3Writer, wav } from "./sound.js";
import * as voices from "./voices.js";
import * as scene from "./scene.js";
import * as web from "./webpage.js";

const $ = (id) => document.getElementById(id);
const AHEAD = 3; // sentences prepared while the current one plays
const CHARS_PER_SECOND = 15;

let doc = null;
let sentences = []; // { text, block, aside, and either el (reader) or range (web page) }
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

function explain(error) {
  if (!(error instanceof ExtractError)) console.error(error);
  return error instanceof ExtractError ? error.message : "Something went wrong while opening that. Try pasting the text instead.";
}

async function openText(read) {
  $("problem").hidden = true;
  $("go").disabled = $("pick").disabled = true;
  try {
    const opened = await read();
    trip++;
    history.pushState({}, "", "./?last");
    store.set("last", { doc: opened });
    showReader(opened);
  } catch (error) {
    showStart();
    $("problem").textContent = explain(error);
    $("problem").hidden = false;
  } finally {
    $("go").disabled = $("pick").disabled = false;
  }
}

function openFile(file) {
  if (file) openText(() => fromFile(file));
}

// The hills of the start page: the opening of a book about books, read where it stands.
const SAMPLE = [
  "Alice was beginning to get very tired of sitting by her sister on the bank, and of having nothing to do.",
  "Once or twice she had peeped into the book her sister was reading, but it had no pictures or conversations in it.",
  "\u201cAnd what is the use of a book,\u201d thought Alice, \u201cwithout pictures or conversations?\u201d",
  "So she was considering in her own mind, whether the pleasure of making a daisy-chain would be worth the trouble of getting up and picking the daisies, when suddenly a White Rabbit with pink eyes ran close by her.",
];
function playSample(index) {
  if (!doc) {
    trip++;
    sentences = SAMPLE.map((text, i) => ({ text, block: i, hill: true }));
    document.body.classList.add("sampling");
    begin({ title: "Alice\u2019s Adventures in Wonderland", source: "sample", language: "en", rtl: false }, index, false);
  }
  play(index);
}
$("sample-play").addEventListener("click", () => playSample(0));
let screenHeight = 0;
function drawHills() {
  screenHeight = scene.drawHills($("hills"), SAMPLE, playSample);
  if (doc?.source === "sample") lightHills();
  placeSun();
}
function lightHills() {
  $("hills").querySelectorAll("tspan").forEach((run) => run.classList.toggle("on", Number(run.dataset.i) === current));
}

$("form").addEventListener("submit", (event) => {
  event.preventDefault();
  const text = $("input").value.trim();
  if (!text) return $("input").focus();
  // A few words with no full stop are something to look up. Anything longer is something to read.
  if (asLink(text) || (text.split(/\s+/).length <= 6 && !/[\n.!?\u061f\u3002]/.test(text))) typed(text);
  else openText(() => fromText(text));
});
$("input").addEventListener("keydown", (event) => {
  const long = $("input").value.includes("\n");
  const send = event.key === "Enter" && !event.shiftKey && (!long || event.ctrlKey || event.metaKey);
  if (send && !event.isComposing) { event.preventDefault(); $("form").requestSubmit(); }
});
const fitInput = () => { $("input").style.height = "auto"; $("input").style.height = `${Math.min(220, $("input").scrollHeight)}px`; };
$("input").addEventListener("input", fitInput);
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

// --- browsing the web --------------------------------------------------------

const pages = new Map(); // address -> { html } or { doc }, so that going back is instant
const places = new Map(); // address -> the sentence reached there
let trip = 0; // goes up with every page asked for, so that late answers are ignored
let win = null; // the window of the web page on show, or null

// Safari ignores clicks inside a frame that may not run scripts. There the page's own rule against
// scripts (see tidy) does that work alone.
const isSafari = /AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium|Edg\//.test(navigator.userAgent);
const SANDBOX = `allow-same-origin allow-forms${isSafari ? " allow-scripts" : ""}`;

/** Every page gets a new frame. Reusing one would add steps of its own to the browser's Back button. */
function freshFrame() {
  const frame = $("frame").cloneNode();
  frame.removeAttribute("srcdoc");
  frame.setAttribute("sandbox", SANDBOX);
  $("frame").replaceWith(frame);
  return frame;
}

const short = (url) => (url ?? "").replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
const addressOf = (url) => `./?url=${encodeURIComponent(url)}`;

/** Go to a page as a browser would. If something was being read, reading carries on there. */
function visit(url) {
  try { url = new URL(url).href; } catch { return notice("That does not look like a web address."); }
  history.pushState({}, "", addressOf(url));
  browse(url, playing);
}

function typed(text) {
  text = text.trim();
  if (!text) return;
  const url = asLink(text);
  visit(url ?? `https://${($("language").value || navigator.language || "en").split("-")[0]}.wikipedia.org/w/index.php?search=${encodeURIComponent(text)}`);
}

async function browse(url, andPlay = false) {
  const mine = ++trip;
  pause();
  forgetClips();
  setView("web");
  win = null;
  missedRanges = [];
  doc = null;
  sentences = [];
  $("player").hidden = true;
  $("address").value = short(url);
  $("address").blur();
  $("loading").hidden = false;
  $("page-problem").hidden = true;
  const key = url.replace(/#.*/, "");
  try {
    const page = pages.get(key) ?? await fetchPage(key);
    if (mine !== trip) return;
    pages.set(key, page);
    if (pages.size > 30) pages.delete(pages.keys().next().value);
    if (page.doc) return showReader(page.doc, places.get(key) ?? 0, andPlay);

    const { html, title } = web.tidy(page.html, key);
    const frame = freshFrame();
    await web.display(frame, html);
    if (mine !== trip) return;
    const shown = frame.contentWindow;
    shown.document.documentElement.style.zoom = look.size;
    web.uncover(shown);
    listen(shown, key);
    $("loading").hidden = true;
    remember(key, title);
    const read = await web.readFrame(shown, title, key);
    if (mine !== trip) return;
    win = shown;
    sentences = read.sentences;
    const anchor = sentenceAfter(new URL(url).hash);
    begin(read.doc, anchor ?? places.get(key) ?? read.start, anchor !== null || places.has(key));
    if (andPlay) play(current);
  } catch (error) {
    if (mine !== trip) return;
    $("page-problem").querySelector("p").textContent = explain(error);
    $("original").href = key;
    $("page-problem").hidden = false;
  } finally {
    if (mine === trip) $("loading").hidden = true;
  }
}

/** The first sentence at or after a "#section" on the page, or null. */
function sentenceAfter(hash) {
  if (hash.length < 2 || !win) return null;
  let id = hash.slice(1);
  try { id = decodeURIComponent(id); } catch { /* keep it as it is */ }
  const target = win.document.getElementById(id) ?? win.document.getElementsByName(id)[0];
  if (!target) return null;
  target.scrollIntoView();
  const found = sentences.findIndex(({ range }) =>
    target.contains(range.startContainer) || target.compareDocumentPosition(range.startContainer) & 4);
  return found < 0 ? null : found;
}

/** Clicks, searches and keys inside the web page. */
function listen(shown, key) {
  const page = shown.document;
  page.addEventListener("click", (event) => {
    const link = event.target.closest?.("a[href], area[href]");
    if (link) {
      event.preventDefault();
      let url;
      try { url = new URL(link.getAttribute("href"), page.baseURI); } catch { return; }
      if (!/^https?:$/.test(url.protocol)) return;
      if (url.href.replace(/#.*/, "") === key && url.hash) {
        const found = sentenceAfter(url.hash);
        if (found !== null) go(found);
      } else if (event.ctrlKey || event.metaKey) window.open(addressOf(url.href));
      else visit(url.href);
      return;
    }
    if (!win || event.target.closest?.("input, textarea, select, button, summary, label") || String(shown.getSelection() ?? "").trim()) return;
    const found = web.sentenceAt(shown, sentences, event);
    if (found >= 0) play(found);
  });
  page.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.target;
    if ((form.getAttribute("method") ?? "get").toLowerCase() !== "get") {
      return notice("Forms that send information, such as signing in, do not work here.", 6);
    }
    const url = new URL(form.getAttribute("action") ?? "", page.baseURI);
    url.search = new URLSearchParams([...new FormData(form)].filter(([, value]) => typeof value === "string"));
    if (/^https?:$/.test(url.protocol)) visit(url.href);
  });
  page.addEventListener("keydown", keys);
}

function remember(url, title) {
  const { hostname } = new URL(url);
  const sites = (store.get("sites") ?? []).filter((s) => new URL(s.url).hostname !== hostname);
  store.set("sites", [{ url, title: title || hostname }, ...sites].slice(0, 6));
}

$("address-form").addEventListener("submit", (event) => { event.preventDefault(); typed($("address").value); });
$("address").addEventListener("focus", () => {
  $("address").value = new URLSearchParams(location.search).get("url") ?? "";
  $("address").select();
});
$("address").addEventListener("blur", () => { $("address").value = short(new URLSearchParams(location.search).get("url")); });
$("back-page").addEventListener("click", () => history.back());
$("forward-page").addEventListener("click", () => history.forward());
$("retry").addEventListener("click", () => route());
$("reader-toggle").addEventListener("click", async () => {
  const url = new URLSearchParams(location.search).get("url");
  const page = pages.get(url?.replace(/#.*/, ""));
  if (!page?.html) return;
  if (win === null) return browse(url);
  const mine = ++trip;
  try {
    const plain = await fromHtml(page.html, url);
    if (mine === trip) showReader(plain, 0, playing);
  } catch (error) {
    notice(explain(error), 6);
  }
});

/** Show whatever the address of this tab says: a web page, the last text, or the start. */
function route() {
  const url = new URLSearchParams(location.search).get("url");
  const last = store.get("last");
  trip++;
  if (/^https?:/i.test(url ?? "")) browse(url);
  else if (new URLSearchParams(location.search).has("last") && last?.doc) showReader(last.doc, store.get("position") ?? 0);
  else showStart();
}
addEventListener("popstate", route);

// --- the page being read ---------------------------------------------------

function setView(view) {
  document.body.classList.remove("sampling");
  $("start").hidden = view !== "start";
  $("reader").hidden = view !== "reader";
  $("web").hidden = view !== "web";
  $("bar").hidden = view === "start";
  document.body.classList.toggle("browsing", view === "web");
  const url = new URLSearchParams(location.search).get("url");
  $("reader-toggle").hidden = !url || view === "start" || Boolean(pages.get(url.replace(/#.*/, ""))?.doc);
  $("width-row").hidden = view !== "reader";
  $("reader-toggle").setAttribute("aria-pressed", String(view === "reader"));
  if (view === "reader") $("address").value = short(url);
  if (view !== "web") { win = null; freshFrame(); }
}

function showStart() {
  pause();
  doc = null;
  setView("start");
  $("player").hidden = true;
  $("input").value = "";
  fitInput();
  setTime(scene.timeNow());
  document.title = "Aloud";
  const saved = store.get("last");
  $("resume").hidden = !saved?.doc;
  if (saved?.doc) label($("resume"), saved.doc.title, "Your text");
  $("sites").replaceChildren(...(store.get("sites") ?? []).map(({ url, title }) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "place";
    label(button, title, new URL(url).hostname.replace(/^www\./, ""));
    button.addEventListener("click", () => visit(url));
    return button;
  }));
  $("again").hidden = !$("sites").children.length && $("resume").hidden;
  scrollTo(0, 0);
  drawHills();
}

function label(button, title, from) {
  const [name, place] = [document.createElement("strong"), document.createElement("span")];
  name.textContent = title;
  name.dir = "auto";
  place.textContent = from;
  button.replaceChildren(name, place);
}

function showReader(opened, position = 0, andPlay = false) {
  pause();
  forgetClips();
  setView("reader");
  doc = opened;
  sentences = [];
  const article = $("article");
  article.replaceChildren();
  article.lang = doc.language;
  article.dir = $("reader").dir = doc.rtl ? "rtl" : "ltr";
  const headings = [];

  const make = (tag, className, text) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    return el;
  };
  if (doc.showTitle) article.append(make("h1", "", doc.title));
  const tags = { heading: "h2", paragraph: "p", item: "p", quote: "blockquote" };
  doc.blocks.forEach((block, b) => {
    const el = make(block.isTitle ? "h1" : tags[block.type], block.type === "item" ? "item" : "");
    el.dir = "auto";
    if (block.type === "heading" && !block.isTitle && block.sentences.length) headings.push([block.sentences.join(" "), sentences.length]);
    block.sentences.forEach((text) => {
      const span = make("span", "s", text);
      span.dataset.i = sentences.length;
      sentences.push({ text, block: b, el: span });
      el.append(span, " ");
    });
    article.append(el);
  });
  $("contents").hidden = headings.length < 3;
  $("contents").replaceChildren(...headings.map(([text, first]) => {
    const link = make("button", "", text);
    link.type = "button";
    link.dir = "auto";
    link.dataset.first = first;
    link.addEventListener("click", () => {
      sentences[first].el.scrollIntoView({ block: "start" });
      go(first);
    });
    return link;
  }));
  scrollTo(0, 0);
  begin(doc, position, position > 0);
  if (andPlay) play(current);
}

/** Get the player ready for the sentences now on show. */
function begin(opened, position, scroll) {
  doc = opened;
  $("player").hidden = false;
  document.title = `${doc.title} – Aloud`;
  notice("");
  listLanguages();
  chooseLanguage(doc.language);
  current = Math.min(position, sentences.length - 1);
  mark(scroll);
  prepare(current);
}

$("article").addEventListener("click", (event) => {
  const span = event.target.closest(".s");
  if (span && !String(getSelection())) play(Number(span.dataset.i));
});
$("home").addEventListener("click", () => {
  if ($("start").hidden) history.pushState({}, "", "./");
  route();
});
$("resume").addEventListener("click", () => {
  history.pushState({}, "", "./?last");
  route();
});

function mark(scroll = true) {
  const { el, range } = sentences[current];
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (range) {
    web.highlight(win, "aloud", [range]);
    places.set(doc.source, current);
    const box = range.getBoundingClientRect();
    if (scroll && (box.top < 50 || box.bottom > win.innerHeight - 30)) {
      win.scrollBy({ top: box.top - win.innerHeight * 0.3, behavior: calm ? "auto" : "smooth" });
    }
  } else if (el) {
    document.querySelector(".s.on")?.classList.remove("on");
    el.classList.add("on");
    const links = [...$("contents").children];
    const here = links.findLast((link) => Number(link.dataset.first) <= current);
    links.forEach((link) => link.toggleAttribute("aria-current", link === here));
    if (!doc.source) store.set("position", current);
  } else {
    lightHills();
    const lit = [...$("hills").querySelectorAll(".on")].map((run) => run.getBoundingClientRect());
    const over = Math.max(0, ...lit.map((box) => box.bottom)) - (innerHeight - $("player").offsetHeight - 24);
    if (over > 0) scrollBy({ top: over, behavior: calm ? "auto" : "smooth" });
  }
  if (scroll && el) {
    const box = el.getBoundingClientRect();
    const floor = innerHeight - $("player").offsetHeight;
    if (box.top < 84 || box.bottom > floor - 40) {
      scrollTo({ top: scrollY + box.top - floor * 0.3, behavior: calm ? "auto" : "smooth" });
    }
  }
  const strip = $("strip");
  strip.setAttribute("aria-valuemax", sentences.length);
  strip.setAttribute("aria-valuenow", current + 1);
  strip.setAttribute("aria-valuetext", `Sentence ${current + 1} of ${sentences.length}`);
  showPlace();
  showTimeLeft();
}

function showTimeLeft() {
  const chars = sentences.slice(current).reduce((sum, s) => sum + (s.aside ? 0 : s.text.length), 0);
  const minutes = chars / CHARS_PER_SECOND / 60 / speed();
  $("left").textContent = minutes < 1 ? "Under a minute left"
    : minutes < 60 ? `${Math.round(minutes)} min left`
    : `${Math.floor(minutes / 60)} h ${Math.round(minutes % 60)} min left`;
}

// --- the day -----------------------------------------------------------------------

let time = 0; // 0 is sunrise, 1 is the middle of the night
let walk = () => {};

function setTime(to) {
  time = to;
  const sky = look.theme === "light" ? "morning" : look.theme === "dark" ? "night" : scene.skyAt(time);
  if (document.documentElement.dataset.sky !== sky) {
    document.documentElement.dataset.sky = sky;
    document.querySelector("meta[name=theme-color]").content = scene.PAGES[sky];
  }
  placeSun();
}

/** On the start page the sun sails over the hills beside the words; on a phone, below them. */
function placeSun() {
  const width = $("scene").clientWidth;
  const height = screenHeight;
  if (!width || !height) return;
  const [from, to] = width > 900 ? [0.56, 0.93] : [0.56, 0.88];
  const [top, low] = width > 900 ? [0.2, 0.62] : [0.5, 0.62];
  const high = scene.skyAt(time) === "night" ? 0.85 : Math.sin(Math.PI * Math.min(1, time / 0.9));
  $("sun").style.transform = `translate(${width * (from + (to - from) * time)}px, ${height * (low - (low - top) * high)}px)`;
  $("sun").setAttribute("aria-valuenow", Math.round(time * 100));
  $("sun").setAttribute("aria-valuetext", scene.skyAt(time));
}

function dragSun(event) {
  const width = $("scene").clientWidth;
  const [from, to] = width > 900 ? [0.56, 0.93] : [0.56, 0.88];
  const share = (event.clientX - $("scene").getBoundingClientRect().left) / $("scene").getBoundingClientRect().width;
  setTime(Math.max(0, Math.min(1, (share - from) / (to - from))));
}
$("sun").addEventListener("pointerdown", (event) => {
  event.preventDefault();
  $("sun").focus({ preventScroll: true });
  $("sun").setPointerCapture(event.pointerId);
  $("sun").classList.add("held");
  $("sun").addEventListener("pointermove", dragSun);
});
for (const end of ["pointerup", "pointercancel"]) {
  $("sun").addEventListener(end, () => { $("sun").classList.remove("held"); $("sun").removeEventListener("pointermove", dragSun); });
}
$("sun").addEventListener("keydown", (event) => {
  const by = { ArrowRight: 0.05, ArrowUp: 0.05, ArrowLeft: -0.05, ArrowDown: -0.05 }[event.key];
  if (by) { event.preventDefault(); event.stopPropagation(); setTime(Math.max(0, Math.min(1, time + by))); }
});
new ResizeObserver(drawHills).observe($("scene"));
document.fonts.ready.then(drawHills);

/** Put the player's sun over the sentence being read, and let the day move on. */
function showPlace(dragged) {
  const share = dragged ?? (current + 0.5) / sentences.length;
  walk(share);
  const x = doc.rtl ? 1 - share : share;
  const night = scene.skyAt(share) === "night";
  $("strip-sun").style.left = `${x * 100}%`;
  $("strip-sun").style.top = `${night ? 26 : 50 - 30 * Math.sin(Math.PI * Math.min(1, share / 0.9))}%`;
  setTime(dragged ?? (sentences.length > 1 ? current / (sentences.length - 1) : 0.4));
}
function drawStrip() {
  if (!sentences.length || !doc) return;
  walk = scene.drawHorizon($("horizon"), sentences.map((s) => s.text.length), doc.rtl) ?? walk;
  showPlace();
}
new ResizeObserver(drawStrip).observe($("strip"));

// --- text size, page width and colours -------------------------------------------

const SIZES = [0.8, 0.9, 1, 1.15, 1.3, 1.5, 1.75, 2];
const look = { size: 1, width: "full", theme: "auto", ...store.get("look") };
if (!SIZES.includes(look.size)) look.size = 1;

function applyLook() {
  const root = document.documentElement;
  root.style.setProperty("--size", look.size);
  root.dataset.width = look.width;
  if (win) win.document.documentElement.style.zoom = look.size;
  setTime(time);
  $("size").textContent = `${Math.round(look.size * 100)}%`;
  $("smaller").disabled = look.size === SIZES[0];
  $("larger").disabled = look.size === SIZES.at(-1);
  document.querySelectorAll("[data-look] button").forEach((button) =>
    button.setAttribute("aria-pressed", String(look[button.parentElement.dataset.look] === button.value)));
}
function changeLook(name, value) {
  look[name] = value;
  store.set("look", look);
  applyLook();
  if (doc) mark(); // the place being read may have moved off the screen
}
const resize = (by) => { const to = SIZES[SIZES.indexOf(look.size) + by]; if (to) changeLook("size", to); };
$("smaller").addEventListener("click", () => resize(-1));
$("larger").addEventListener("click", () => resize(1));
document.querySelectorAll("[data-look] button").forEach((button) =>
  button.addEventListener("click", () => changeLook(button.parentElement.dataset.look, button.value)));

function showLook(open) {
  $("look").hidden = !open;
  $("look-button").setAttribute("aria-expanded", String(open));
}
$("look-button").addEventListener("click", () => showLook($("look").hidden));
addEventListener("pointerdown", (event) => { if (!event.target.closest(".look")) showLook(false); });
addEventListener("blur", () => showLook(false)); // a click inside the web page
addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("look").hidden) { showLook(false); $("look-button").focus(); }
});
applyLook();

const shareAt = (event) => {
  const box = $("strip").getBoundingClientRect();
  const share = Math.max(0, Math.min(0.9999, (event.clientX - box.left) / box.width));
  return doc.rtl ? 1 - share : share;
};
const dragStrip = (event) => showPlace(shareAt(event));
$("strip").addEventListener("pointerdown", (event) => {
  $("strip").setPointerCapture(event.pointerId);
  $("strip").classList.add("held");
  dragStrip(event);
  $("strip").addEventListener("pointermove", dragStrip);
});
$("strip").addEventListener("pointercancel", () => endDrag());
$("strip").addEventListener("pointerup", (event) => {
  endDrag();
  const at = Math.min(sentences.length - 1, Math.floor(shareAt(event) * sentences.length));
  go(sentences[at].aside ? following(at) ?? at : at); // not into a menu
});
function endDrag() {
  $("strip").classList.remove("held");
  $("strip").removeEventListener("pointermove", dragStrip);
}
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
const onDevice = () => voice().startsWith("device:");
const useGpu = () => !$("gpu-row").hidden && $("gpu").checked;
const speed = () => Number($("speed").value);

function clip(index) {
  const key = `${voice()}|${index}`;
  if (!clips.has(key)) {
    const abort = new AbortController();
    const promise = voices.synthesize(voice(), sentences[index].text, $("language").value, { gpu: useGpu(), signal: abort.signal })
      .then(({ audio: samples, rate }) => URL.createObjectURL(wav(samples, rate)));
    promise.catch(() => clips.delete(key)); // so that it can be tried again
    clips.set(key, { promise, abort });
  }
  return clips.get(key).promise;
}

function drop(key) {
  const { promise, abort } = clips.get(key);
  clips.delete(key);
  abort.abort();
  promise.then(URL.revokeObjectURL, () => {});
}
const forgetClips = () => [...clips.keys()].forEach(drop);

function prepare(index) {
  const wanted = new Set();
  if (voice() && !onDevice()) {
    for (let i = index, n = 0; i !== null && n <= AHEAD; i = following(i), n++) wanted.add(`${voice()}|${i}`);
  }
  for (const key of clips.keys()) if (!wanted.has(key)) drop(key);
  for (const key of wanted) clip(Number(key.slice(key.lastIndexOf("|") + 1))).catch(() => {});
}

function setPlaying(on) {
  playing = on;
  $("player").classList.toggle("playing", on);
  $("play").setAttribute("aria-label", on ? "Pause" : "Play");
  if ("mediaSession" in navigator) navigator.mediaSession.playbackState = on ? "playing" : "paused";
}

function silence() {
  turn++;
  audio.pause();
  voices.stopDevice();
  $("player").classList.remove("waiting");
}
function pause() {
  silence();
  setPlaying(false);
}

// Resolves when the clip has finished, or when something else has taken over.
function playClip(url, mine) {
  return new Promise((done, fail) => {
    audio.onended = done;
    audio.onerror = () => (mine === turn ? fail(new Error("That sentence could not be played.")) : done());
    audio.onpause = () => { if (mine !== turn) done(); };
    audio.src = url;
    audio.preservesPitch = true;
    audio.playbackRate = speed();
    audio.play().catch((error) => (mine === turn ? fail(error) : done()));
  });
}

/** The next sentence to read, or the one before. Menus and side notes are read only when clicked. */
function following(index, direction = 1) {
  const { aside, block } = sentences[index];
  for (let i = index + direction; i >= 0 && i < sentences.length; i += direction) {
    if (!sentences[i].aside || (aside && sentences[i].block === block)) return i;
  }
  return null;
}

let missedRanges = [];
function miss({ el, range }) {
  el?.classList.add("missed");
  if (range) web.highlight(win, "aloud-missed", missedRanges = [...missedRanges, range]);
}

async function speakSentence(index, mine) {
  if (onDevice()) {
    return voices.speakOnDevice(voice(), sentences[index].text, $("language").value, speed(), () => mine === turn);
  }
  const slow = setTimeout(() => mine === turn && $("player").classList.add("waiting"), 350);
  let url;
  try {
    url = await clip(index);
  } finally {
    clearTimeout(slow);
    if (mine === turn) $("player").classList.remove("waiting");
  }
  if (mine === turn) await playClip(url, mine);
}

async function play(index) {
  if (!voice()) return notice("This device has no voice for this language. Choose another language.");
  silence();
  const mine = turn;
  current = Math.max(0, Math.min(index, sentences.length - 1));
  setPlaying(true);
  notice("");
  let missed = 0;
  try {
    while (true) {
      mark();
      prepare(current);
      try {
        await speakSentence(current, mine);
        missed = 0;
      } catch (error) {
        if (mine !== turn) return;
        if (!(error instanceof voices.UnsupportedText)) throw error;
        // One line in another script should not stop the whole text.
        miss(sentences[current]);
        notice(`${error.message} Unread sentences are underlined.`);
        if (++missed >= 5) throw error;
      }
      if (mine !== turn) return;
      const upcoming = following(current);
      if (upcoming === null) return setPlaying(false);
      const newBlock = sentences[current].block !== sentences[upcoming].block;
      await wait((newBlock ? 450 : 130) / speed());
      if (mine !== turn) return;
      current = upcoming;
    }
  } catch (error) {
    if (mine !== turn) return;
    pause();
    notice(error.name === "NotAllowedError" ? "Press play to start." : error.message);
  }
}

let loading = false;
voices.events.progress = (percent, bytes) => {
  if (bytes < 1e6) return; // small files, such as another voice of the same kind
  loading = true;
  notice(`Getting the voice ready, first time only: ${percent}%`);
};
let paces = [];
voices.events.speed = (pace) => {
  if (loading) { loading = false; notice(""); }
  paces = [...paces, pace].slice(-3);
  if (paces.length === 3 && Math.max(...paces) < speed() && playing && $("notice").hidden) {
    notice("This device makes this voice slower than it plays, so there may be pauses. "
      + (!$("gpu-row").hidden && !$("gpu").checked ? "Try the graphics chip option below."
        : voices.voicesFor($("language").value).some((v) => v.engine === "device") ? "This device's own voices are instant." : ""));
  }
};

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
const step = (direction) => { const to = following(current, direction); if (to !== null) go(to); };
$("back").addEventListener("click", () => step(-1));
$("next").addEventListener("click", () => step(1));
function keys(event) {
  if ($("player").hidden || event.target.closest?.("select, textarea, input, button, a, summary") || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key === " ") { event.preventDefault(); toggle(); }
  if (event.key === "ArrowRight") step(1);
  if (event.key === "ArrowLeft") step(-1);
}
addEventListener("keydown", keys);
$("options").addEventListener("click", () => {
  const open = $("player").classList.toggle("open");
  $("options").setAttribute("aria-expanded", String(open));
});
if ("mediaSession" in navigator) {
  const on = (name, action) => navigator.mediaSession.setActionHandler(name, action);
  on("play", () => play(current));
  on("pause", pause);
  on("previoustrack", () => step(-1));
  on("nexttrack", () => step(1));
}

// --- voice, language and speed ---------------------------------------------

const named = (type, code) => {
  try { return new Intl.DisplayNames(["en"], { type }).of(code) ?? code; } catch { return code; }
};

function listLanguages() {
  const chosen = $("language").value;
  $("language").replaceChildren(...voices.languages()
    .map((code) => new Option(named("language", code), code))
    .sort((a, b) => a.text.localeCompare(b.text)));
  if (chosen) $("language").value = chosen;
}

function chooseLanguage(code) {
  if (!voices.languages().includes(code)) {
    notice(`There is no voice for ${named("language", code)} on this device, so an English one is chosen.`);
    code = "en";
  }
  $("language").value = code;
  listVoices();
}

function listVoices() {
  const code = $("language").value;
  const list = voices.voicesFor(code);
  $("voice").replaceChildren(...Object.entries(voices.GROUPS).flatMap(([engine, label]) => {
    const options = list.filter((v) => v.engine === engine).map((v) => new Option(v.name, v.id));
    if (!options.length) return [];
    const group = document.createElement("optgroup");
    group.label = label;
    group.append(...options);
    return [group];
  }));
  const liked = store.get("voices")?.[code];
  $("voice").value = list.some((v) => v.id === liked) ? liked : voices.usualVoice(code, list)?.id ?? "";
  describeVoice();
}

function describeVoice() {
  const online = voices.voicesFor($("language").value).find((v) => v.id === voice())?.online;
  $("privacy").textContent = !voice() ? ""
    : online ? "Your browser makes this voice online, so its maker receives the text."
    : "This voice is made on this device. The text is not sent anywhere.";
  $("gpu-row").hidden = !hasGpu || onDevice();
  $("save").disabled = !saving && (onDevice() || !voice());
  $("save").title = onDevice() ? "Choose a Kokoro or Supertonic voice to save an MP3" : "";
}

function voiceChanged() {
  describeVoice();
  forgetClips();
  paces = [];
  document.querySelectorAll(".missed").forEach((el) => el.classList.remove("missed"));
  missedRanges = [];
  if (win) web.highlight(win, "aloud-missed", []);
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
  audio.playbackRate = speed();
  store.set("speed", $("speed").value);
  showTimeLeft();
  if (playing && onDevice()) play(current);
});
$("gpu").addEventListener("change", () => { store.set("gpu", $("gpu").checked); voiceChanged(); });
// Browsers find the device's voices a moment after the page opens.
globalThis.speechSynthesis?.addEventListener?.("voiceschanged", () => {
  if (!doc || playing) return;
  const before = voice();
  listLanguages();
  chooseLanguage(voices.languages().includes(doc.language) ? doc.language : $("language").value);
  if (voice() !== before) prepare(current);
});

// --- saving an MP3 -----------------------------------------------------------

let saving = null;
$("save").addEventListener("click", async () => {
  if (saving) return saving.abort();
  saving = new AbortController();
  const { signal } = saving;
  const [name, language, gpu, title, all] = [voice(), $("language").value, useGpu(), doc.title, sentences.filter((s) => !s.aside)];
  const label = (done) => { $("save").textContent = `Cancel MP3 (${Math.floor((done / all.length) * 100)}%)`; };
  label(0);
  try {
    let writer;
    let skipped = 0;
    for (let i = 0; i < all.length; i++) {
      try {
        const { audio: samples, rate } = await voices.synthesize(name, all[i].text, language, { gpu, priority: 1, signal });
        writer ??= Object.assign(await mp3Writer(rate), { rate });
        if (rate === writer.rate) writer.write(samples);
        writer.silence(all[i].block === all[i + 1]?.block ? 0.15 : 0.5);
      } catch (error) {
        if (!(error instanceof voices.UnsupportedText)) throw error;
        skipped++;
      }
      label(i + 1);
    }
    if (skipped === all.length) throw new Error("This voice cannot read this text. Choose a voice in its language.");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(writer.finish());
    link.download = `${title.replace(/[\\/:*?"<>|\x00-\x1f]+/g, " ").replace(/\s+/g, " ").slice(0, 100).replace(/^[ .]+|[ .]+$/g, "") || "audio"}.mp3`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    notice(skipped ? `MP3 saved. ${skipped} of ${all.length} sentences were left out because this voice cannot read them.`
      : "MP3 saved.", skipped ? 0 : 5);
  } catch (error) {
    if (error.name !== "AbortError") notice(error.message);
  } finally {
    saving = null;
    $("save").textContent = "Save as MP3";
    describeVoice();
  }
});
addEventListener("beforeunload", (event) => { if (saving) event.preventDefault(); });

// --- start -------------------------------------------------------------------

let hasGpu = false;
navigator.gpu?.requestAdapter().then((found) => {
  hasGpu = Boolean(found) && !found.info?.isFallbackAdapter;
  if (doc) describeVoice();
}, () => {});

$("gpu").checked = store.get("gpu") ?? false;
$("speed").value = store.get("speed") ?? "1";
$("bookmark").href = `javascript:void open(${JSON.stringify(new URL("./", location.href).href)}+"?url="+encodeURIComponent(location.href))`;
$("bookmark").addEventListener("click", (event) => {
  event.preventDefault();
  $("bookmark-help").textContent = "Drag this to your bookmarks bar instead of clicking it here.";
});

// Links arrive here from the bookmark button and from a phone's Share menu.
const shared = new URLSearchParams(location.search);
const sharedLink = [shared.get("url"), ...(shared.get("text") ?? "").split(/\s+/)].find((t) => t && /^https?:\/\//i.test(t));
const sharedText = shared.get("text")?.trim();
if (sharedLink || sharedText) {
  history.replaceState({}, "", sharedLink ? addressOf(sharedLink) : location.pathname);
  if (sharedLink) route();
  else { showStart(); openText(() => fromText(sharedText)); }
} else route();

if ("serviceWorker" in navigator) {
  // The first visit has to load twice: only then may voices use several processor cores.
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!crossOriginIsolated && !isSafari && !$("start").hidden && !$("input").value && !$("browse-input").value && !sessionStorage.getItem("reloaded")) {
      sessionStorage.setItem("reloaded", "1");
      location.reload();
    }
  });
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
