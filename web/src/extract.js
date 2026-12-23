// Pull readable text out of links and files, as a list of blocks:
// { type: "heading" | "paragraph" | "item" | "quote", sentences: [...] }
import { clean, isRtl, isSpeakable, sentenceLanguage, splitSentences } from "./text.js";

const READER = "https://r.jina.ai/"; // fetches pages for us: browsers may not read other sites
const MAX_FILE = 100 * 1024 * 1024;
const MAX_UNZIPPED = 300 * 1024 * 1024;
export const SUPPORTED = "PDF, Word (.docx), EPUB, HTML, Markdown and plain text";

export class ExtractError extends Error {}

// --- building the document -------------------------------------------------

export async function detectLanguage(text) {
  const byScript = sentenceLanguage(text, "");
  if (byScript && !["ar", "hi", "ru"].includes(byScript)) return byScript;
  if (!byScript) text = text.replace(/[^\p{Script=Latin}\p{P}\s]/gu, ""); // quotes in other scripts confuse the guess
  if (!byScript && text.length < 25) return globalThis.navigator?.language?.split("-")[0] ?? "en"; // too short to tell
  const { detect } = await import("tinyld/light");
  return detect(text.slice(0, 4000)) || byScript || "en";
}

export async function toDocument(title, rawBlocks, source = "") {
  const blocks = [];
  for (const [type, content] of rawBlocks) {
    const sentences = splitSentences(content).filter(isSpeakable);
    if (sentences.length) blocks.push({ type, sentences });
  }
  if (!blocks.length) throw new ExtractError("No readable text was found there.");
  const [first] = blocks;
  const opening = first.sentences.join(" ");
  const given = clean(title ?? "");
  title = given || (first.type === "heading" ? opening : first.sentences[0]).slice(0, 80);
  if (first.type === "heading" && opening.toLowerCase() === title.toLowerCase()) first.isTitle = true;
  const language = await detectLanguage(blocks.slice(0, 60).flatMap((b) => b.sentences).join(" "));
  return { title, showTitle: Boolean(given) && !first.isTitle, source, language, rtl: isRtl(language), blocks };
}

// --- plain text and markdown ------------------------------------------------

export function fromText(content, title = "", source = "") {
  const blocks = [];
  for (const chunk of content.replace(/\r\n?/g, "\n").split(/\n\s*\n/)) {
    let prose = [];
    const flush = () => { blocks.push(["paragraph", prose.join(" ")]); prose = []; };
    for (const raw of chunk.split("\n")) {
      const line = raw.trim().replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
      const heading = line.match(/^#{1,6}\s+(.*)/);
      const item = line.match(/^(?:[-*•+]|\d{1,3}[.)])\s+(.*)/);
      if (!heading && !item) { prose.push(line); continue; }
      flush();
      blocks.push(heading ? ["heading", heading[1]] : ["item", item[1]]);
    }
    flush();
  }
  const opening = blocks.find(([, text]) => text.trim());
  return toDocument(opening?.[0] === "heading" ? "" : title, blocks, source); // a real title beats a file name
}

// --- web pages ---------------------------------------------------------------

// Lists of sources are for looking up, not for listening to.
const SOURCES = new Set(["references", "notes", "citations", "sources", "footnotes", "external links", "further reading",
  "bibliography", "المراجع", "مراجع", "مصادر", "المصادر", "وصلات خارجية", "هوامش"]);

export const isSourceHeading = (text) => SOURCES.has(text.replace(/\[.*?\]/g, "").trim().replace(/:$/, "").toLowerCase());

export function withoutSources(blocks) {
  let skipping = false;
  return blocks.filter(([type, content]) => {
    if (type === "heading") skipping = isSourceHeading(content);
    return !skipping && !/^[↑^]\s/.test(content);
  });
}

const KINDS = { H1: "heading", H2: "heading", H3: "heading", H4: "heading", H5: "heading", H6: "heading",
  LI: "item", DT: "item", DD: "item", BLOCKQUOTE: "quote", TR: "paragraph", P: "paragraph", PRE: "paragraph" };
const SKIP = new Set(["SCRIPT", "STYLE", "NAV", "NOSCRIPT", "TEMPLATE", "SVG", "MATH", "BUTTON", "SELECT", "TEXTAREA", "FIGURE", "IFRAME"]);
const BLOCK = new Set([...Object.keys(KINDS), "DIV", "SECTION", "ARTICLE", "MAIN", "HEADER", "FOOTER", "ASIDE", "UL", "OL", "DL",
  "TABLE", "TBODY", "THEAD", "TFOOT", "BODY", "HR"]);

/** Every run of text between block-level elements becomes one block. */
export function readElements(root) {
  const blocks = [];
  let text = "";
  const flush = (kind) => { if (text.trim()) blocks.push([kind, text]); text = ""; };
  const walk = (node, kind, inCell = false) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) text += child.data;
      if (child.nodeType !== 1) continue;
      const tag = child.tagName.toUpperCase();
      if (SKIP.has(tag) || child.getAttribute("aria-hidden") === "true") continue;
      if (tag === "BR") text += " ";
      else if (BLOCK.has(tag) && !inCell) {
        flush(kind);
        const inner = KINDS[tag] && !(tag === "P" && kind !== "paragraph") ? KINDS[tag] : kind;
        walk(child, inner);
        flush(inner);
      } else {
        const cell = tag === "TD" || tag === "TH";
        walk(child, kind, inCell || cell);
        if (inCell && BLOCK.has(tag)) text += " ";
        if (cell) text = text.trimEnd() + (text.trim() ? ", " : "");
      }
    }
  };
  walk(root, "paragraph");
  flush("paragraph");
  return blocks.map(([kind, content]) => [kind, content.replace(/, $/, "")]);
}

const parse = (html, type = "text/html") => new DOMParser().parseFromString(html, type);

export async function fromHtml(html, source = "") {
  const { default: { Readability } } = await import("@mozilla/readability");
  const page = parse(html);
  const heading = clean(page.querySelector("h1")?.textContent ?? "");
  const article = new Readability(page, { charThreshold: 200 }).parse();
  if (!article?.content) {
    throw new ExtractError("That page did not give up any article text. Copy the text and paste it here instead.");
  }
  const title = article.title?.toLowerCase().includes(heading.toLowerCase()) && heading.length > 3 ? heading : article.title;
  return toDocument(title, withoutSources(readElements(parse(`<html><body>${article.content}</body></html>`).body)), source);
}

// --- links -------------------------------------------------------------------

async function read(url, asHtml) {
  let response;
  try {
    response = await fetch(READER + url, { headers: asHtml ? { "x-respond-with": "html" } : {} });
  } catch {
    throw new ExtractError("The link reader could not be reached. Check your connection, or paste the text instead.");
  }
  if (response.status === 429) throw new ExtractError("Too many links in a short time. Wait a minute and try again.");
  if (!response.ok) {
    const error = new ExtractError("That page could not be opened here. Try again, or open the original and paste its text into Aloud.");
    error.refused = true;
    throw error;
  }
  return response.text();
}

/** Either { html } for a web page, or { doc } for anything else that has text in it. */
export async function fetchPage(url) {
  if (!/\.(pdf|txt|md)$/i.test(new URL(url).pathname)) {
    // The service sometimes fails to give a page's design but can still give its words.
    const html = await read(url, true).catch((error) => { if (!error.refused) throw error; return ""; });
    if (/^\s*(<!doctype html|<html|<!--)/i.test(html)) return { html };
  }
  return { doc: await fromReader(url) };
}

async function fromReader(url) {
  const answer = await read(url, false);
  const [head, body] = answer.split(/^Markdown Content:\s*$/m);
  const title = head.match(/^Title: (.*)$/m)?.[1] ?? "";
  return fromText(body ?? answer, title, url);
}

// --- files -------------------------------------------------------------------

async function fromPdf(data, title) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("./pdf.worker.js", document.baseURI).href;
  let pdf;
  try {
    pdf = await pdfjs.getDocument({ data }).promise;
  } catch {
    throw new ExtractError("That PDF could not be opened. It may be damaged or password protected.");
  }
  const pages = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const { items } = await (await pdf.getPage(n)).getTextContent();
    const lines = items.map((item) => (item.str ?? "") + (item.hasEOL ? "\n" : "")).join("").split("\n");
    pages.push(lines.map(clean).filter(Boolean));
  }
  title = (await pdf.getMetadata().catch(() => null))?.info?.Title || title;
  await pdf.loadingTask.destroy();
  if (!pages.flat().length) {
    throw new ExtractError("That PDF is made of pictures of pages, so there is no text to read. Reading scans is not supported yet.");
  }
  return toDocument(title, joinLines(withoutPageEdges(pages)));
}

/** Running headers and footers sit at the page edges and repeat, apart from the number. */
export function withoutPageEdges(pages) {
  const key = (line) => line.replace(/\d+/g, "#");
  const seen = new Map();
  for (const page of pages) {
    for (const k of new Set([...page.slice(0, 2), ...page.slice(-2)].map(key))) seen.set(k, (seen.get(k) ?? 0) + 1);
  }
  const repeats = (line) => seen.get(key(line)) >= 3 && seen.get(key(line)) > pages.length / 3;
  return pages.flatMap((page) => page.filter((line, i) =>
    !((i < 2 || i > page.length - 3) && (repeats(line) || /^(page\s*)?\d{1,4}$/i.test(line)))));
}

/** PDFs store lines, not paragraphs: a short line that ends a sentence ends a paragraph. */
export function joinLines(lines) {
  const usual = lines.map((l) => l.length).sort((a, b) => a - b)[Math.floor(lines.length * 0.75)];
  const blocks = [];
  let current = "";
  for (const line of lines) {
    current = current.endsWith("-") && /^\p{Ll}/u.test(line) ? current.slice(0, -1) + line : `${current} ${line}`.trim();
    if (line.length < usual * 0.8 && /[.!?:؟。]["'”’)\]]*$/.test(line)) {
      blocks.push(["paragraph", current]);
      current = "";
    }
  }
  blocks.push(["paragraph", current]);
  return blocks;
}

async function unzip(data) {
  const { unzipSync } = await import("fflate");
  let total = 0;
  try {
    return unzipSync(data, {
      filter: (file) => {
        if (/\.(jpe?g|png|gif|svg|webp|ttf|otf|woff2?|mp[34]|css)$/i.test(file.name)) return false;
        total += file.originalSize;
        if (total > MAX_UNZIPPED) throw new ExtractError("That file is too large to open.");
        return true;
      },
    });
  } catch (error) {
    if (error instanceof ExtractError) throw error;
    throw new ExtractError("That file is damaged and could not be opened.");
  }
}

async function fromDocx(data, title) {
  await unzip(data); // refuses damaged and oversized files before the real reader sees them
  const { default: mammoth } = await import("mammoth/mammoth.browser.js");
  const { value } = await mammoth.convertToHtml({ arrayBuffer: data.buffer }).catch(() => {
    throw new ExtractError("That Word file could not be opened.");
  });
  const blocks = readElements(parse(value).body);
  return toDocument(blocks[0]?.[0] === "heading" ? "" : title, blocks);
}

async function fromEpub(data, title) {
  const files = await unzip(data);
  const text = (path) => new TextDecoder().decode(files[path]);
  const tags = (node, name) => [...node.getElementsByTagNameNS("*", name)];
  const blocks = [];
  try {
    const opfPath = tags(parse(text("META-INF/container.xml"), "application/xml"), "rootfile")[0].getAttribute("full-path");
    const opf = parse(text(opfPath), "application/xml");
    title = tags(opf, "title")[0]?.textContent || title;
    const hrefs = new Map(tags(opf, "item").map((i) => [i.getAttribute("id"), i.getAttribute("href")]));
    for (const ref of tags(opf, "itemref")) {
      const href = hrefs.get(ref.getAttribute("idref"));
      if (!href) continue;
      const path = decodeURIComponent(new URL(href, `http://book/${opfPath}`).pathname.slice(1));
      if (files[path]) blocks.push(...readElements(parse(text(path).replace(/<title\s*\/>/gi, "")).body));
    }
  } catch {
    throw new ExtractError("That EPUB could not be opened. It may be damaged or copy protected.");
  }
  return toDocument(title, blocks);
}

function decode(data) {
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder("utf-16le").decode(data);
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder("utf-16be").decode(data);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return new TextDecoder("windows-1252").decode(data);
  }
}

export async function fromFile(file) {
  if (file.size > MAX_FILE) throw new ExtractError("That file is over 100 MB, which is too large to open.");
  const data = new Uint8Array(await file.arrayBuffer());
  const dot = file.name.lastIndexOf(".");
  const stem = dot > 0 ? file.name.slice(0, dot) : file.name;
  const extension = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : "";
  if (new TextDecoder().decode(data.slice(0, 5)) === "%PDF-") return fromPdf(data, stem);
  if (extension === "docx") return fromDocx(data, stem);
  if (extension === "epub") return fromEpub(data, stem);
  if (["html", "htm", "xhtml"].includes(extension)) return fromHtml(decode(data));
  if (["txt", "text", "md", "markdown"].includes(extension)) return fromText(decode(data), stem);
  throw new ExtractError(`That kind of file is not supported. Try ${SUPPORTED}.`);
}
