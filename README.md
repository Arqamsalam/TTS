# Aloud

Browse the web, open a file or paste some text, and listen to it.

**The website: https://arqamsalam.github.io/TTS/**

It is free, needs no account or key, and works on computers and phones. There is no server: the voices run in
the visitor's own browser, so files and pasted text stay on the device unless a voice marked "online" is chosen.

## Switch the website on

This is needed once. In this repository on GitHub open **Settings → Pages**, and under **Build and deployment** choose:

- Source: **Deploy from a branch**
- Branch: the branch holding this code, and the folder **/docs**

Press **Save**. The address above works a minute or two later, and every push to that branch updates it.

## Voices

| Voices | Languages | First use | Licence |
| --- | --- | --- | --- |
| [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) | English | 93 MB download, then kept | Apache 2.0 |
| [Supertonic 3](https://huggingface.co/Supertone/supertonic-3) | 31, including Arabic | 400 MB download, then kept | OpenRAIL-M: commercial use allowed, harmful uses listed in it are not |
| The device's own | Whatever is installed | Instant | Part of the device |

Computers start with Kokoro for English and phones with their own voices. MP3s can be made with Kokoro and Supertonic.

## Browsing

Type an address, or a few words to look them up on Wikipedia. The page opens inside Aloud with its own look.
Click any text to hear it from there. Click a link to go to the next page; if something was being read, reading
carries on there. Back and forward work, and **Text only** shows just the article, across the whole width.

**Text size**, at the top right, makes the text larger or smaller, sets a full or narrow page, and sets the sky.
Aloud remembers it.

**Every text is a day.** The colours move from sunrise to starlight as the text goes on. The hills in the player are
drawn from the text, higher where sentences are longer, and the sun marks the place; drag it to move. To keep one look,
set the sky to Day or Night. The start page follows the clock.

Pages are shown with their scripts removed, which keeps visitors safe but means that signing in, videos, and
sites that work like apps do not function. General web search is not included.

## Good to know

- Web pages are fetched through [Jina Reader](https://jina.ai/reader), because browsers may not read other sites directly.
  It sees the addresses, and allows about 20 requests a minute per visitor.
- Pages behind a login cannot be opened. Paste the text instead.
- Pictures and styles of a page come straight from that website, so it can see that they were loaded.
- Scanned PDFs (pictures of pages) have no text to read yet.

## Changing the website

The source is in `web/`. `docs/` is built from it, so do not edit `docs/` by hand.

```bash
cd web
npm install
npm test
npm run build
```

The MP3 encoder, [lamejs](https://www.npmjs.com/package/@breezystack/lamejs), is LGPL and is built as its own file in `docs/chunks/`.
Other licences are in the `*.LEGAL.txt` files beside the code.

---

# Aloud for Windows: listen to anything you highlight

A small program that works everywhere on your computer, not only in the browser.

1. Highlight text in any program: Word, a PDF, an email, an ebook.
2. Press **Ctrl+Alt+A**.
3. A small landscape appears and reads it, from sunrise to the stars. Press the same keys again to stop, or highlight something else and press them to switch.

### Install it

1. Download [Aloud-Setup.exe](https://github.com/Arqamsalam/TTS/releases/latest/download/Aloud-Setup.exe).
2. Run it.
3. Windows may warn that it does not know who made it, because the program is not signed. Choose **More info**, then **Run anyway**.

It needs Windows 10 or 11 and no administrator password. The English voices are included (the download is about 250 MB),
so it works without internet from the first moment, also on office networks that block downloads. Aloud lives next to the clock; click its icon for the settings.

### Good to know

- **Voices.** Kristin and John start instantly, even on slow computers. Heart and the other natural voices sound better and need
  a second or two to begin. Choose in the settings.
- **Privacy.** Aloud looks at text only when you press the shortcut, and does not watch your keyboard. English stays on your
  computer unless you pick a voice marked online. Other languages use Microsoft's online voices, and Aloud asks before the first one.
- **Your clipboard.** Aloud copies the highlighted text for a moment and then puts back what you had copied. If you turned on
  Windows' clipboard history (Win+V), the text shows up there.
- **Where it cannot help.** Books that forbid copying, pictures of text, and programs that run as administrator.
- **Shortcut taken?** Aloud picks another one and tells you. You can also change it in the settings.

### Working on it

`helper/windows.py` talks to Windows, `helper/reader.py` picks voices and plays them, `helper/bar.py` is what you see.
Every change is built and tried out on a real Windows desktop by `.github/workflows/windows.yml`.
To publish a new download, raise `AppVersion` in `helper/installer.iss`.
To run it from source: `pip install -r requirements-helper.txt`, then `python -m helper`.

---

# The desktop version

This one runs on your own computer with Python. It adds Microsoft's online voices, which are not meant for public websites.

### Start it

You need [Python](https://www.python.org/downloads/) 3.10 to 3.13. In this folder, run:

```bash
python3 start.py
```

On Windows use `py start.py`. The first run installs what it needs and downloads the Kokoro voice
(about 330 MB), so give it a few minutes. After that it opens in seconds at http://127.0.0.1:8000.

### What it does

- Opens web links, PDF, Word (.docx), EPUB, HTML, Markdown and plain text, and removes menus, page numbers and reference lists.
- Highlights each sentence as it is read. Click any sentence, or any bar in the strip, to jump there.
- Picks a voice in the language of the text.
- Saves the whole thing as an MP3.
- Space plays and pauses; the left and right arrows move by a sentence.

### The voices

| Voices | Where they run | Languages |
| --- | --- | --- |
| [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) (Apache 2.0) | On your computer. Your text stays there. | English |
| Microsoft Edge, through [edge-tts](https://github.com/rany2/edge-tts) | Online. Your text is sent to Microsoft. | Over 70, including Arabic |

The Edge voices are an unofficial route to a service made for the Edge browser. They are fine to try for
yourself, but could stop working, and are not a basis for a public or commercial site. For that, use Azure's own API.

If an English Edge voice fails, Kokoro takes over and the page says so. It never happens the other way round.

### Limits

- Scanned PDFs (pictures of pages) have no text to read yet.
- Pages that need a login, or that build themselves with JavaScript, cannot be fetched. Paste the text instead.
- It is made for one person on their own computer. There are no accounts, so do not put it on the open internet as it is.

### Working on it

```bash
.venv/bin/pip install -r requirements-dev.txt
.venv/bin/python -m pytest
```

`app/extract.py` reads links and files, `app/text.py` splits sentences, `app/voices.py` speaks, `app/main.py` is the
web API and `static/` is the page. Audio and models are kept in `data/`; it is safe to delete.
