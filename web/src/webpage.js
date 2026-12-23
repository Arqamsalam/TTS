// Shows a web page inside Aloud: its real layout, with its scripts removed, and every sentence ready to be read.
//
// The page sits in a sandboxed frame that may not run scripts. That is what makes it safe to give
// Aloud access to the frame: nothing in the page can act on that access.
import { ExtractError, detectLanguage, isSourceHeading } from "./extract.js";
import { clean, isRtl, isSpeakable, sentenceSpans } from "./text.js";

const NEVER = "script, noscript, template, object, embed, applet, base, iframe, frame, portal, meta[http-equiv], link[rel~=preload], link[rel~=prefetch], link[rel~=modulepreload], link[rel~=manifest]";
const SIDE = "nav, footer, aside, form, button, label, select, figure, [role=navigation], [role=banner], [role=contentinfo], "
  + "[role=complementary], [role=search], [role=menu], [role=dialog], [aria-hidden=true], .infobox, .hatnote, .toc, #toc, #siteSub, .reflist, .references";
const SILENT = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "MATH", "TEXTAREA", "SELECT", "VIDEO", "AUDIO", "CANVAS", "IFRAME", "OPTION"]);

/** Rebuild the page's HTML so that it is safe and works away from its own address. */
export function tidy(html, url) {
  const page = new DOMParser().parseFromString(html, "text/html");
  const base = new URL(page.querySelector("base[href]")?.getAttribute("href") ?? "", url).href;
  page.querySelectorAll(NEVER).forEach((el) => el.remove());
  for (const el of page.querySelectorAll("*")) {
    for (const { name, value } of [...el.attributes]) {
      if (/^on/i.test(name) || (/^(href|src|action|formaction|xlink:href)$/i.test(name) && /^\s*(javascript|vbscript):/i.test(value))) {
        el.removeAttribute(name);
      }
    }
  }
  // Pictures that scripts would have loaded later
  for (const img of page.querySelectorAll("img, source")) {
    const src = img.getAttribute("data-src") ?? img.getAttribute("data-lazy-src") ?? img.getAttribute("data-original");
    const srcset = img.getAttribute("data-srcset");
    if (src && img.tagName === "IMG") img.setAttribute("src", src);
    if (srcset) img.setAttribute("srcset", srcset);
  }
  const make = (tag, attributes) => {
    const el = page.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
    return el;
  };
  const style = make("style", { "data-aloud": "" });
  style.textContent = "::highlight(aloud) { background-color: #ffe066; color: #161b26; }"
    + "::highlight(aloud-missed) { text-decoration: underline dotted; }"
    + "html, body { overflow: auto !important; } body { position: static !important; }";
  page.head.prepend(
    make("meta", { charset: "utf-8" }),
    make("meta", { "http-equiv": "Content-Security-Policy", content: "script-src 'none'; object-src 'none'; frame-src 'none'; connect-src 'none'; form-action 'none'" }),
    make("meta", { name: "referrer", content: "no-referrer" }),
    make("base", { href: base }),
  );
  page.head.append(style);
  return { html: `<!doctype html>${page.documentElement.outerHTML}`, title: clean(page.title) };
}

/** Load a tidied page into the frame and wait for its styles, but not for ever. */
export function display(frame, html) {
  return new Promise((done) => {
    const timer = setTimeout(done, 6000);
    frame.onload = () => { clearTimeout(timer); done(); };
    frame.srcdoc = html;
  });
}

/** Without scripts nothing can close a cookie notice, so take away whatever covers the page. */
export function uncover(win) {
  const area = win.innerWidth * win.innerHeight;
  for (const el of win.document.body.querySelectorAll("*")) {
    const style = win.getComputedStyle(el);
    if (style.position !== "fixed") continue;
    const box = el.getBoundingClientRect();
    const covers = box.width * box.height > area * 0.3;
    if (covers || /cookie|consent|gdpr|newsletter|paywall|popup|modal|overlay/i.test(`${el.id} ${el.getAttribute("class")}`)) {
      el.style.setProperty("display", "none", "important");
    }
  }
}

/** Gather the visible text, block by block, remembering where on the page each piece came from. */
function gather(win) {
  const blocks = [];
  let pieces = []; // { node, at } : where in the block's text each text node starts
  let text = "";
  const flush = (owner) => {
    if (isSpeakable(text)) blocks.push({ text, pieces, owner });
    pieces = [];
    text = "";
  };
  const walk = (element, owner) => {
    for (const child of element.childNodes) {
      if (child.nodeType === 3) {
        if (child.data) { pieces.push({ node: child, at: text.length }); text += child.data; }
        continue;
      }
      if (child.nodeType !== 1 || SILENT.has(child.tagName.toUpperCase()) || child.classList.contains("mw-editsection")) continue;
      if (child.tagName === "BR") { text += "\n"; continue; }
      const style = win.getComputedStyle(child);
      if (style.display === "none" || style.visibility === "hidden") continue;
      if (/^(inline|contents|ruby)/.test(style.display) && !["absolute", "fixed"].includes(style.position)) {
        walk(child, owner);
        if (style.display !== "inline") text += " ";
      } else {
        flush(owner);
        walk(child, child);
        flush(child);
      }
    }
  };
  walk(win.document.body, win.document.body);
  flush(win.document.body);
  return blocks;
}

const isHeading = (el) => el.closest("h1, h2, h3, h4, h5, h6, [role=heading]");

/** How much of a block is links: menus and "related" lists are nearly all links, prose is not. */
function linkShare({ text, pieces }) {
  let linked = 0;
  for (const { node } of pieces) if (node.parentElement.closest("a")) linked += node.data.trim().length;
  return linked / Math.max(1, text.trim().length);
}

export async function readFrame(win, title, url) {
  const { document: page } = win;
  const blocks = gather(win);
  let inSources = false;
  for (const block of blocks) {
    const { owner } = block;
    block.heading = Boolean(isHeading(owner));
    if (block.heading) inSources = isSourceHeading(block.text);
    block.side = inSources || /^\s*[↑^]\s/.test(block.text) || Boolean(owner.closest(SIDE))
      || Boolean(owner.closest("header") && !owner.closest("article, main"));
    block.links = !block.heading && linkShare(block) > 0.6;
  }
  // On a page that is mainly a list of links, such as a contents page, the links are the text.
  const prose = blocks.filter((b) => !b.side && !b.links).reduce((n, b) => n + b.text.trim().length, 0);
  const skipLinks = prose > 600;

  const sentences = [];
  blocks.forEach((block, index) => {
    for (const [from, to] of sentenceSpans(block.text)) {
      const text = clean(block.text.slice(from, to));
      if (!isSpeakable(text)) continue;
      const range = page.createRange();
      range.setStart(...place(block.pieces, from));
      range.setEnd(...place(block.pieces, to, true));
      sentences.push({ text, block: index, range, aside: block.side || (block.links && skipLinks) });
    }
  });
  if (!sentences.length) throw new ExtractError("No readable text was found on that page.");
  const main = sentences.filter((s) => !s.aside);
  const language = await detectLanguage((main.length ? main : sentences).slice(0, 80).map((s) => s.text).join(" "));

  const h1 = [...page.querySelectorAll("article h1, main h1, [role=main] h1, h1")].find((h) => isSpeakable(h.textContent));
  const after = (s) => h1 && (h1.contains(s.range.startContainer) || h1.compareDocumentPosition(s.range.startContainer) & 4);
  let start = sentences.findIndex((s) => !s.aside && after(s));
  if (start < 0) start = Math.max(0, sentences.findIndex((s) => !s.aside));
  return { doc: { title: title || clean(h1?.textContent ?? "") || new URL(url).hostname, source: url, language, rtl: isRtl(language) }, sentences, start };
}

function place(pieces, offset, isEnd = false) {
  let found = pieces[0];
  for (const piece of pieces) {
    if (isEnd ? piece.at < offset : piece.at <= offset) found = piece;
    else break;
  }
  return [found.node, Math.min(offset - found.at, found.node.data.length)];
}

/** The sentence under a click, or the first of the block that was clicked. */
export function sentenceAt(win, sentences, { clientX: x, clientY: y, target }) {
  const page = win.document;
  const spot = page.caretPositionFromPoint?.(x, y);
  const caret = spot ? [spot.offsetNode, spot.offset] : (() => {
    const range = page.caretRangeFromPoint?.(x, y);
    return range && [range.startContainer, range.startOffset];
  })();
  if (!caret || caret[0].nodeType !== 3) return -1;
  const exact = sentences.findIndex(({ range }) => range.isPointInRange(...caret));
  if (exact < 0) return -1;
  // The nearest letter may be far from an empty spot, so make sure the click was on the text.
  const near = [...sentences[exact].range.getClientRects()].some((r) => x > r.left - 12 && x < r.right + 12 && y > r.top - 8 && y < r.bottom + 8);
  return near || target.contains(caret[0]) && target.closest("p, li, h1, h2, h3, h4, h5, h6, td, blockquote") ? exact : -1;
}

export function highlight(win, name, ranges) {
  const { CSS, Highlight } = win;
  if (CSS?.highlights) CSS.highlights.set(name, new Highlight(...ranges));
  else if (name === "aloud" && ranges[0]) { // older browsers: a selection shows the place just as well
    const selection = win.getSelection();
    selection.removeAllRanges();
    selection.addRange(ranges[0]);
  }
}
