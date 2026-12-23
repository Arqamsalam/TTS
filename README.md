# Aloud

Paste a link, drop in a file or type some text, and listen to it.

## Start it

You need [Python](https://www.python.org/downloads/) 3.10 to 3.13. In this folder, run:

```bash
python3 start.py
```

On Windows use `py start.py`. The first run installs what it needs and downloads the Kokoro voice
(about 330 MB), so give it a few minutes. After that it opens in seconds at http://127.0.0.1:8000.

## What it does

- Opens web links, PDF, Word (.docx), EPUB, HTML, Markdown and plain text, and removes menus, page numbers and reference lists.
- Highlights each sentence as it is read. Click any sentence, or any bar in the strip, to jump there.
- Picks a voice in the language of the text.
- Saves the whole thing as an MP3.
- Space plays and pauses; the left and right arrows move by a sentence.

## The voices

| Voices | Where they run | Languages |
| --- | --- | --- |
| [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) (Apache 2.0) | On your computer. Your text stays there. | English |
| Microsoft Edge, through [edge-tts](https://github.com/rany2/edge-tts) | Online. Your text is sent to Microsoft. | Over 70, including Arabic |

The Edge voices are an unofficial route to a service made for the Edge browser. They are fine to try for
yourself, but could stop working, and are not a basis for a public or commercial site. For that, use Azure's own API.

If an English Edge voice fails, Kokoro takes over and the page says so. It never happens the other way round.

## Limits

- Scanned PDFs (pictures of pages) have no text to read yet.
- Pages that need a login, or that build themselves with JavaScript, cannot be fetched. Paste the text instead.
- It is made for one person on their own computer. There are no accounts, so do not put it on the open internet as it is.

## Working on it

```bash
.venv/bin/pip install -r requirements-dev.txt
.venv/bin/python -m pytest
```

`app/extract.py` reads links and files, `app/text.py` splits sentences, `app/voices.py` speaks, `app/main.py` is the
web API and `static/` is the page. Audio and models are kept in `data/`; it is safe to delete.
