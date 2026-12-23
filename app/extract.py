"""Pull readable text out of links and files, as a list of blocks.

A block is {"type": "heading" | "paragraph" | "item" | "quote", "sentences": [...]}.
"""
import asyncio
import io
import ipaddress
import os
import re
import socket
import zipfile
from collections import Counter
from pathlib import PurePosixPath
from urllib.parse import unquote, urljoin, urlsplit

import docx
import httpx
import pypdfium2
import trafilatura
from docx.table import Table
from lxml import etree

from . import text as t

MAX_DOWNLOAD = 40 * 1024 * 1024
MAX_UNZIPPED = 200 * 1024 * 1024
MAX_REDIRECTS = 5
HEADERS = {
    "User-Agent": "Mozilla/5.0 (compatible; AloudReader/1.0)",
    "Accept": "text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.8",
}
SUPPORTED = "PDF, Word (.docx), EPUB, HTML, Markdown and plain text"


class ExtractError(Exception):
    """Something the reader should be told in plain words."""


# --- building the document -------------------------------------------------


def document(title: str, raw_blocks: list[tuple[str, str]], source: str = "") -> dict:
    blocks = []
    for kind, content in raw_blocks:
        sentences = [s for s in t.split_sentences(content) if t.is_speakable(s)]
        if sentences:
            blocks.append({"type": kind, "sentences": sentences})
    if not blocks:
        raise ExtractError("No readable text was found there.")
    first = blocks[0]
    opening = " ".join(first["sentences"])
    given = t.clean(title or "")
    title = given or (opening if first["type"] == "heading" else first["sentences"][0])[:80]
    if first["type"] == "heading" and opening.lower() == title.lower():
        first["is_title"] = True
    language = t.detect_language(" ".join(s for b in blocks[:60] for s in b["sentences"]))
    return {
        "title": title,
        "show_title": bool(given) and not first.get("is_title"),
        "source": source,
        "language": language,
        "rtl": t.is_rtl(language),
        "blocks": blocks,
    }


# --- plain text and markdown ------------------------------------------------


def from_text(content: str, title: str = "") -> dict:
    content = content.replace("\r\n", "\n").replace("\r", "\n")
    blocks = []
    for chunk in re.split(r"\n\s*\n", content):
        prose: list[str] = []
        for line in chunk.split("\n"):
            line = re.sub(r"!?\[([^\]]+)\]\([^)]*\)", r"\1", line.strip())  # markdown links
            heading = re.match(r"#{1,6}\s+(.*)", line)
            item = re.match(r"(?:[-*•+]|\d{1,3}[.)])\s+(.*)", line)
            if heading or item:
                blocks.append(("paragraph", " ".join(prose)))
                prose = []
                blocks.append(("heading", heading[1]) if heading else ("item", item[1]))
            else:
                prose.append(line)
        blocks.append(("paragraph", " ".join(prose)))
    opening = next((kind for kind, content in blocks if content.strip()), "")
    return document("" if opening == "heading" else title, blocks)  # a real title beats a file name


# --- web pages ---------------------------------------------------------------


def _inline(node) -> str:
    return " ".join("".join(node.itertext()).split())


def _walk(node, out: list) -> None:
    for child in node:
        if child.tag == "head":
            out.append(("heading", _inline(child)))
        elif child.tag == "list":
            out.extend(("item", _inline(item)) for item in child.iter("item"))
        elif child.tag == "quote":
            out.append(("quote", _inline(child)))
        elif child.tag == "table":
            for row in child.iter("row"):
                out.append(("paragraph", ", ".join(filter(None, map(_inline, row.iter("cell"))))))
        elif child.tag == "div":
            _walk(child, out)
        elif child.tag not in ("graphic", "comments"):
            out.append(("paragraph", _inline(child)))


# Lists of sources are for looking up, not for listening to.
_SOURCES = {"references", "notes", "citations", "sources", "footnotes", "external links", "further reading", "bibliography",
            "المراجع", "مراجع", "مصادر", "المصادر", "وصلات خارجية", "هوامش"}


def _without_sources(blocks: list[tuple[str, str]]) -> list[tuple[str, str]]:
    kept, skipping = [], False
    for kind, content in blocks:
        if kind == "heading":
            skipping = content.strip(" :").lower() in _SOURCES
        if not skipping and not re.match(r"[↑^]\s", content):
            kept.append((kind, content))
    return kept


def from_html(html: bytes | str, url: str = "") -> dict:
    xml = trafilatura.extract(
        html, url=url or None, output_format="xml", with_metadata=True,
        include_comments=False, include_tables=True, favor_recall=True,
    )
    if not xml:
        raise ExtractError(
            "That page did not give up any article text. It may need a login or build itself "
            "with JavaScript. Copy the text and paste it here, or save the page as a PDF."
        )
    root = etree.fromstring(xml.encode(), etree.XMLParser(resolve_entities=False, no_network=True))
    blocks: list[tuple[str, str]] = []
    _walk(root.find("main"), blocks)
    return document(root.get("title") or "", _without_sources(blocks), url)


# --- files -------------------------------------------------------------------


def from_pdf(data: bytes, title: str = "") -> dict:
    try:
        pdf = pypdfium2.PdfDocument(data)
    except pypdfium2.PdfiumError as error:
        raise ExtractError("That PDF could not be opened. It may be damaged or password protected.") from error
    try:
        pages = [
            [line.strip() for line in page.get_textpage().get_text_range().replace("\r", "").split("\n")]
            for page in pdf
        ]
        title = pdf.get_metadata_dict().get("Title") or title
    finally:
        pdf.close()
    if not any(line for page in pages for line in page):
        raise ExtractError(
            "That PDF is made of pictures of pages, so there is no text to read. "
            "Reading scans is not supported yet."
        )

    # Running headers and footers sit at the page edges and repeat, apart from the number.
    def key(line: str) -> str:
        return re.sub(r"\d+", "#", line)

    pages = [[line for line in page if line] for page in pages]
    edges = Counter(k for page in pages for k in {key(line) for line in page[:2] + page[-2:]})
    repeated = {k for k, n in edges.items() if n >= 3 and n > len(pages) / 3}
    lines = []
    for page in pages:
        last = len(page) - 1
        for i, line in enumerate(page):
            at_edge = i < 2 or i > last - 2
            if at_edge and (key(line) in repeated or re.fullmatch(r"(page\s*)?\d{1,4}", line, re.I)):
                continue
            lines.append(line)
    return document(title, _join_lines(lines))


def _join_lines(lines: list[str]) -> list[tuple[str, str]]:
    """PDFs store lines, not paragraphs: a short line that ends a sentence ends a paragraph."""
    if not lines:
        return []
    usual = sorted(map(len, lines))[int(len(lines) * 0.75)]
    blocks, current = [], ""
    for line in lines:
        line = line.replace("\ufffe", "-").replace("\x02", "-")
        if current.endswith("-") and line[:1].islower():
            current = current[:-1] + line
        else:
            current = f"{current} {line}".strip()
        if len(line) < usual * 0.8 and re.search(r"[.!?:؟。][\"'”’)\]]*$", line):
            blocks.append(("paragraph", current))
            current = ""
    blocks.append(("paragraph", current))
    return blocks


def from_docx(data: bytes, title: str = "") -> dict:
    _check_zip(data)
    try:
        doc = docx.Document(io.BytesIO(data))
    except Exception as error:  # python-docx raises many kinds for a bad file
        raise ExtractError("That Word file could not be opened.") from error
    blocks = []
    for part in doc.iter_inner_content():
        if isinstance(part, Table):
            for row in part.rows:
                cells = list(dict.fromkeys(cell.text.strip() for cell in row.cells))
                blocks.append(("paragraph", ", ".join(filter(None, cells))))
            continue
        style = (part.style.name if part.style else "").lower()
        kind = "heading" if style.startswith(("heading", "title")) else "item" if style.startswith("list") else "paragraph"
        blocks.append((kind, part.text))
    return document(doc.core_properties.title or title, blocks)


def from_epub(data: bytes, title: str = "") -> dict:
    _check_zip(data)
    parser = etree.XMLParser(resolve_entities=False, no_network=True, recover=True)
    blocks: list[tuple[str, str]] = []
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as book:
            container = etree.fromstring(book.read("META-INF/container.xml"), parser)
            opf_path = container.find(".//{*}rootfile").get("full-path")
            opf = etree.fromstring(book.read(opf_path), parser)
            title = opf.findtext(".//{*}title") or title
            files = {i.get("id"): i.get("href") for i in opf.iterfind(".//{*}manifest/{*}item")}
            names = set(book.namelist())
            for ref in opf.iterfind(".//{*}spine/{*}itemref"):
                path = str(PurePosixPath(opf_path).parent / unquote(files.get(ref.get("idref")) or ""))
                if path in names:
                    blocks.extend(_book_chapter(book.read(path)))
    except (KeyError, AttributeError, etree.XMLSyntaxError, zipfile.BadZipFile) as error:
        raise ExtractError("That EPUB could not be opened. It may be damaged or copy protected.") from error
    return document(title, blocks)


def _book_chapter(html: bytes) -> list[tuple[str, str]]:
    """Books have no menus or ads to strip, so take every paragraph as it comes."""
    root = etree.fromstring(html, etree.HTMLParser(encoding="utf-8"))
    body = root.find("body") if root is not None else None
    if body is None:
        return []
    etree.strip_elements(body, "script", "style", "nav", with_tail=False)
    kinds = {**{f"h{n}": "heading" for n in range(1, 7)}, "p": "paragraph", "li": "item", "blockquote": "quote", "div": "paragraph"}
    blocks = []
    for node in body.iter(*kinds):
        if any(child.tag in kinds for child in node.iterdescendants()):
            continue  # its children are read instead
        blocks.append((kinds[node.tag], _inline(node)))
    return blocks or [("paragraph", _inline(body))]


def _check_zip(data: bytes) -> None:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            if sum(f.file_size for f in archive.infolist()) > MAX_UNZIPPED:
                raise ExtractError("That file is too large to open.")
    except zipfile.BadZipFile as error:
        raise ExtractError("That file is damaged and could not be opened.") from error


def decode(data: bytes) -> str:
    if data[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return data.decode("utf-16", "replace")
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("cp1252", "replace")


def from_file(name: str, data: bytes) -> dict:
    stem, _, extension = name.rpartition(".")
    extension, stem = extension.lower(), stem or name
    if data[:5] == b"%PDF-":
        return from_pdf(data, stem)
    if extension == "docx":
        return from_docx(data, stem)
    if extension == "epub":
        return from_epub(data, stem)
    if extension in ("html", "htm", "xhtml"):
        return from_html(data)
    if extension in ("txt", "md", "markdown", "text") and b"\0\0\0" not in data:
        return from_text(decode(data), stem)
    raise ExtractError(f"That kind of file is not supported. Try {SUPPORTED}.")


# --- links -------------------------------------------------------------------


def _is_public(address: str) -> bool:
    ip = ipaddress.ip_address(address.split("%")[0])
    ip = getattr(ip, "ipv4_mapped", None) or ip
    return ip.is_global and not ip.is_multicast


async def _check_host(url: str) -> None:
    """Refuse links into the local network: the server must not be a way in."""
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise ExtractError("That does not look like a web link.")
    refusal = ExtractError("That link points to a private network, so it was not opened.")
    try:
        if not _is_public(parts.hostname):
            raise refusal
        return
    except ValueError:
        pass  # a name rather than an IP address
    try:
        found = await asyncio.get_running_loop().getaddrinfo(parts.hostname, None, type=socket.SOCK_STREAM)
    except (socket.gaierror, UnicodeError) as error:
        if _behind_proxy():
            return  # the proxy looks names up, not this machine
        raise ExtractError("That website could not be found. Check the link.") from error
    if not all(_is_public(entry[4][0]) for entry in found):
        raise refusal


def _behind_proxy() -> bool:
    return any(os.environ.get(n) for n in ("HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"))


def _check_peer(response: httpx.Response) -> None:
    """The name may have resolved differently the second time, so check the real connection."""
    stream = response.extensions.get("network_stream")
    peer = stream.get_extra_info("server_addr") if stream else None
    if peer and not _behind_proxy() and not _is_public(peer[0]):
        raise ExtractError("That link points to a private network, so it was not opened.")


async def download(url: str) -> tuple[str, str, bytes]:
    """Return the final address, the content type and the body."""
    async with httpx.AsyncClient(headers=HEADERS, timeout=20) as client:
        for _ in range(MAX_REDIRECTS + 1):
            await _check_host(url)
            try:
                async with client.stream("GET", url) as response:
                    _check_peer(response)
                    if response.is_redirect:
                        url = urljoin(url, response.headers["location"])
                        continue
                    if response.status_code in (401, 402, 403, 429):
                        raise ExtractError(
                            f"That site refused to share the page (error {response.status_code}). "
                            "Copy the text and paste it here instead."
                        )
                    if response.is_error:
                        raise ExtractError(f"That page could not be loaded (error {response.status_code}).")
                    body = bytearray()
                    async for chunk in response.aiter_bytes():
                        body += chunk
                        if len(body) > MAX_DOWNLOAD:
                            raise ExtractError("That page is too large to open.")
                    return url, response.headers.get("content-type", ""), bytes(body)
            except httpx.TimeoutException as error:
                raise ExtractError("That website took too long to answer.") from error
            except (httpx.HTTPError, httpx.InvalidURL) as error:
                raise ExtractError("That website could not be reached. Check the link.") from error
        raise ExtractError("That link keeps redirecting and never arrives.")


async def from_url(url: str) -> dict:
    url, content_type, body = await download(url)
    name = unquote(PurePosixPath(urlsplit(url).path).name)
    if body[:5] == b"%PDF-" or name.lower().endswith((".docx", ".epub")):
        doc = await asyncio.to_thread(from_file, name or "document.pdf", body)
    elif content_type.startswith(("text/plain", "text/markdown")):
        doc = await asyncio.to_thread(from_text, decode(body), name)
    elif "html" in content_type or not content_type:
        doc = await asyncio.to_thread(from_html, body, url)
    else:
        raise ExtractError(f"That link is not something that can be read. Try {SUPPORTED}.")
    return {**doc, "source": url}
