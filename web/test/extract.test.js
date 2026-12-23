import assert from "node:assert/strict";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import { DOMParser } from "linkedom";
import { ExtractError, fromFile, fromHtml, fromText, fetchPage, joinLines, readElements, withoutPageEdges, withoutSources } from "../src/extract.js";

globalThis.DOMParser = DOMParser;
const sentences = (doc) => doc.blocks.flatMap((b) => b.sentences);

test("text, markdown and titles", async () => {
  const doc = await fromText("# My title\nFirst line\nsecond line.\n\n- one\n- two [link](http://x.y)", "file name");
  assert.deepEqual(doc.blocks.map((b) => b.type), ["heading", "paragraph", "item", "item"]);
  assert.deepEqual(sentences(doc), ["My title", "First line second line.", "one", "two link"]);
  assert.equal(doc.title, "My title");
  assert.equal(doc.showTitle, false);
  assert.equal((await fromText("The river was high.", "diary")).showTitle, true);
  assert.equal((await fromText("The river was high.")).showTitle, false);
});

test("languages", async () => {
  const arabic = await fromText("هذا نص باللغة العربية. نريد أن نسمعه بصوت واضح.");
  assert.ok(arabic.language === "ar" && arabic.rtl);
  assert.equal((await fromText("The river was high this morning and we counted the birds.")).language, "en");
  assert.equal((await fromText("Le fleuve était haut ce matin et nous avons compté les oiseaux.")).language, "fr");
});

test("a short quote in another script does not change the language", async () => {
  assert.equal((await fromText("# Field notes\nThe river was high. قال رسول الله. We counted herons.")).language, "en");
});

test("web pages lose their menus", async () => {
  const story = `<p>${"This is a real paragraph about birds, and about their songs. ".repeat(6)}</p>`.repeat(2);
  const page = `<html><head><title>Birds | Site</title></head><body><nav><a href="/">Menu link</a></nav><article><h1>Birds</h1>${story}</article></body></html>`;
  const doc = await fromHtml(page);
  assert.equal(doc.title, "Birds");
  assert.ok(!sentences(doc).join(" ").includes("Menu link"));
});

test("elements become blocks", () => {
  const page = new DOMParser().parseFromString("<html><body><h2>One</h2><div>Loose <b>text</b><p>Para<br>two</p></div><ul><li>a<ul><li>b</li></ul></li></ul><blockquote><p>Said.</p></blockquote><table><tr><td>x</td><td>y</td></tr></table><script>no</script></body></html>", "text/html");
  assert.deepEqual(readElements(page.body), [["heading", "One"], ["paragraph", "Loose text"], ["paragraph", "Para two"],
    ["item", "a"], ["item", "b"], ["quote", "Said."], ["paragraph", "x, y"]]);
});

test("reference lists are left out", () => {
  const kept = withoutSources([["heading", "Birds"], ["paragraph", "They sing."], ["heading", "References[edit]"], ["item", "Smith 2001"],
    ["heading", "Songs"], ["paragraph", "Loud ones."], ["item", "↑ Jones 1999"]]);
  assert.deepEqual(kept.map(([, t]) => t), ["Birds", "They sing.", "Songs", "Loud ones."]);
});

test("PDF lines", () => {
  const pages = ["one", "two", "three", "four"].map((w, i) => ["The Running Header", `Page body ${w} starts here and contin-`, `ues on, where ${w} ends.`, String(i + 1)]);
  assert.deepEqual(joinLines(withoutPageEdges(pages)).map(([, t]) => t).filter(Boolean),
    ["one", "two", "three", "four"].map((w) => `Page body ${w} starts here and continues on, where ${w} ends.`));
});

test("EPUB", async () => {
  const book = zipSync({
    "META-INF/container.xml": strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/b.opf"/></rootfiles></container>'),
    "OEBPS/b.opf": strToU8('<package xmlns="http://www.idpf.org/2007/opf"><manifest><item id="c" href="c%201.xhtml"/></manifest><spine><itemref idref="c"/></spine></package>'),
    "OEBPS/c 1.xhtml": strToU8("<html><body><h1>One</h1><p>It was café.</p></body></html>"),
  });
  // linkedom has no namespaces, so stand in for the one call that needs them
  const proto = Object.getPrototypeOf(Object.getPrototypeOf(new DOMParser().parseFromString("<a/>", "application/xml")));
  proto.getElementsByTagNameNS ??= function (_, name) { return this.getElementsByTagName(name); };
  const element = Object.getPrototypeOf(new DOMParser().parseFromString("<a/>", "application/xml").documentElement);
  element.getElementsByTagNameNS ??= proto.getElementsByTagNameNS;
  const doc = await fromFile(new File([book], "b.epub"));
  assert.deepEqual(sentences(doc), ["One", "It was café."]);
});

test("bad files explain themselves", async () => {
  for (const [name, data] of [["a.docx", "nope"], ["a.epub", "PK"], ["a.exe", "MZ"], ["a.txt", "   "], ["noextension", "hi"]]) {
    await assert.rejects(fromFile(new File([data], name)), ExtractError, name);
  }
});

test("links", async (t) => {
  const answers = [];
  t.mock.method(globalThis, "fetch", async (url, { headers }) => { answers.push([url, headers["x-respond-with"]]); return new Response("Title: A paper\n\nURL Source: x\n\nMarkdown Content:\nIt was good.\n"); });
  const { doc } = await fetchPage("https://x.org/a.pdf");
  assert.deepEqual([doc.title, sentences(doc), answers], ["A paper", ["It was good."], [["https://r.jina.ai/https://x.org/a.pdf", undefined]]]);
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 429 }));
  await assert.rejects(fetchPage("https://x.org/"), /Too many links/);
  t.mock.method(globalThis, "fetch", async () => new Response("<html><p>Hi</p></html>"));
  assert.deepEqual(await fetchPage("https://x.org/"), { html: "<html><p>Hi</p></html>" });
});

test("a page whose design cannot be fetched still gives its words", async (t) => {
  t.mock.method(globalThis, "fetch", async (_, { headers }) => (headers["x-respond-with"]
    ? new Response("no", { status: 422 })
    : new Response("Title: Opening\n\nMarkdown Content:\nThe first chapter is short.")));
  const { doc } = await fetchPage("https://x.org/a");
  assert.equal(doc.title, "Opening");
  t.mock.method(globalThis, "fetch", async () => new Response("no", { status: 422 }));
  await assert.rejects(fetchPage("https://x.org/a"), /could not be opened/);
});
