import io
import zipfile

import docx
import pytest

from app import extract
from app.extract import ExtractError


def sentences(doc):
    return [s for b in doc["blocks"] for s in b["sentences"]]


def test_text_and_markdown():
    doc = extract.from_text("# My title\nFirst line\nsecond line.\n\n- one\n- two [link](http://x.y)")
    assert [b["type"] for b in doc["blocks"]] == ["heading", "paragraph", "item", "item"]
    assert sentences(doc) == ["My title", "First line second line.", "one", "two link"]
    assert doc["title"] == "My title" and doc["blocks"][0]["is_title"]


def test_language_and_direction():
    doc = extract.from_text("هذا نص باللغة العربية. نريد أن نسمعه بصوت واضح.")
    assert doc["language"] == "ar" and doc["rtl"]


def test_html_drops_menus():
    body = "<p>" + "This is a real paragraph about birds and their songs. " * 6 + "</p>"
    html = f"<html><head><title>Birds</title></head><body><nav><a href=/>Menu link</a></nav><article><h1>Birds</h1>{body * 2}</article></body></html>"
    assert "Menu link" not in " ".join(sentences(extract.from_html(html)))


def test_reference_lists_are_left_out():
    blocks = [("heading", "Birds"), ("paragraph", "They sing."), ("heading", "References"), ("item", "Smith 2001"),
              ("heading", "Songs"), ("paragraph", "Loud ones."), ("item", "↑ Jones 1999")]
    assert [c for _, c in extract._without_sources(blocks)] == ["Birds", "They sing.", "Songs", "Loud ones."]


def test_titles():
    named = extract.from_file("notes.md", b"# Field notes\nThe river was high.")
    assert named["title"] == "Field notes" and not named["show_title"]
    assert extract.from_file("diary.txt", b"The river was high.")["show_title"]
    assert not extract.from_text("The river was high.")["show_title"]


def test_docx():
    word = docx.Document()
    word.add_heading("Report", 1)
    word.add_paragraph("It went well.")
    table = word.add_table(1, 2)
    table.cell(0, 0).text, table.cell(0, 1).text = "Name", "Score"
    out = io.BytesIO()
    word.save(out)
    doc = extract.from_file("r.docx", out.getvalue())
    assert sentences(doc) == ["Report", "It went well.", "Name, Score"]


def epub(chapter):
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        z.writestr("META-INF/container.xml", '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/b.opf"/></rootfiles></container>')
        z.writestr("OEBPS/b.opf", '<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>A Book</dc:title></metadata><manifest><item id="c" href="c%201.xhtml"/></manifest><spine><itemref idref="c"/></spine></package>')
        z.writestr("OEBPS/c 1.xhtml", chapter)
    return out.getvalue()


def test_epub():
    page = '<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title></head><body><h1>One</h1><div><p>It was caf\u00e9 <i>dark</i>.</p></div><blockquote><p>Said so.</p></blockquote></body></html>'
    doc = extract.from_file("b.epub", epub(page))
    assert doc["title"] == "A Book"
    assert sentences(doc) == ["One", "It was caf\u00e9 dark.", "Said so."]


def pdf(pages):
    """The smallest PDF that holds these lines of text."""
    objects = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    kids = []
    for lines in pages:
        stream = "BT /F1 11 Tf 14 TL 60 740 Td " + " ".join(f"({line}) Tj T*" for line in lines) + " ET"
        objects.append(f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream")
        objects.append(f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents {len(objects)} 0 R /Resources << /Font << /F1 3 0 R >> >> >>")
        kids.append(f"{len(objects)} 0 R")
    objects[1] = f"<< /Type /Pages /Kids [{' '.join(kids)}] /Count {len(kids)} >>"
    out, offsets = "%PDF-1.4\n", []
    for n, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += f"{n} 0 obj\n{body}\nendobj\n"
    table = "".join(f"{o:010} 00000 n \n" for o in offsets)
    return (out + f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n{table}trailer << /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{len(out)}\n%%EOF").encode()


def test_pdf_drops_headers_and_joins_lines():
    pages = [["The Running Header", f"Page body {word} starts here and continues on to", f"the following line, where {word} comes to an end.", str(n)]
             for n, word in enumerate(["one", "two", "three", "four"], 1)]
    found = sentences(extract.from_file("a.pdf", pdf(pages)))
    assert found == [f"Page body {w} starts here and continues on to the following line, where {w} comes to an end." for w in ["one", "two", "three", "four"]]


@pytest.mark.parametrize("name, data", [
    ("a.pdf", b"%PDF-1.4 broken"), ("a.pdf", pdf([[]])), ("a.docx", b"nope"), ("a.epub", b"PK\x03\x04"),
    ("a.exe", b"MZ"), ("a.txt", b"   "), ("noextension", b"hello"),
])
def test_bad_files_explain_themselves(name, data):
    with pytest.raises(ExtractError):
        extract.from_file(name, data)


@pytest.mark.parametrize("url", [
    "http://127.0.0.1/", "http://10.0.0.1/", "http://169.254.169.254/", "http://[::1]/", "http://[::ffff:127.0.0.1]/",
    "http://localhost/", "file:///etc/passwd", "ftp://example.com/",
])
@pytest.mark.anyio
async def test_private_links_are_refused(url):
    with pytest.raises(ExtractError):
        await extract.download(url)


@pytest.mark.anyio
async def test_connection_is_checked_even_if_the_name_looked_public(monkeypatch):
    """A name can resolve to a public address first and a private one a moment later."""
    import asyncio

    for name in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"):
        monkeypatch.delenv(name, raising=False)

    async def answer(reader, writer):
        await reader.readline()
        writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\nsecret")
        await writer.drain()
        writer.close()

    async def looks_fine(_):
        return None

    monkeypatch.setattr(extract, "_check_host", looks_fine)
    server = await asyncio.start_server(answer, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    with pytest.raises(ExtractError, match="private"):
        await extract.download(f"http://127.0.0.1:{port}/")
    server.close()
