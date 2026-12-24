"""Use the finished program on a real Windows desktop, the way a person would.

    python tests/windows_check.py path/to/Aloud.exe
"""
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))
from helper import sky  # noqa: E402
from helper import windows as desk  # noqa: E402

SENTENCE = "The grey heron stood very still beside the river. Then it caught a fish."
TARGET = """
import sys, tkinter as tk
root = tk.Tk(); root.title("Some other program"); root.geometry("500x200+40+40"); root.attributes("-topmost", True)
box = tk.Text(root); box.insert("1.0", sys.argv[1]); box.pack()
if sys.argv[1]: box.tag_add("sel", "1.0", "end-1c")
root.after(300, box.focus_force); root.mainloop()
"""
results = []
sys.stdout.reconfigure(encoding="utf-8")


def check(name: str, good: bool, detail="") -> None:
    results.append(good)
    print(f"::{'notice' if good else 'error'} title={'ok' if good else 'FAILED'}: {name}::{detail or '-'}", flush=True)


def wait_for(report: Path, kind: str, after: int = 0, seconds: float = 20):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        lines = [json.loads(x) for x in report.read_text("utf-8").splitlines()] if report.exists() else []
        for index, (k, value) in enumerate(lines[after:], after):
            if k == kind:
                return index, value
        time.sleep(0.1)
    return None, lines[-3:]


def target(text: str) -> subprocess.Popen:
    process = subprocess.Popen([sys.executable, "-c", TARGET, text])
    time.sleep(3)
    return process


def screenshot(name: str):
    from PIL import ImageGrab

    picture = ImageGrab.grab().convert("RGB")
    picture.save(name)
    return picture


def main() -> None:
    # Like an office network that lets nothing through: every voice has to be there already.
    os.environ |= {name: "http://127.0.0.1:9" for name in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY")}
    folder = Path(tempfile.mkdtemp())
    report = folder / "report.jsonl"
    aloud = subprocess.Popen([sys.argv[1], "--report", str(report)], env=os.environ | {"ALOUD_DATA": str(folder / "data")})
    index, shortcut = wait_for(report, "ready", seconds=60)
    check("starts", index is not None, shortcut)
    keys = list(reversed(desk._parse("Ctrl+Alt+A")[2]))

    # Something with several formats, as a picture or a file would have
    html = desk.user32.RegisterClipboardFormatW("HTML Format")
    before = {desk.TEXT: "what was there before\0".encode("utf-16-le"), html: b"<b>before</b>\0"}
    desk.restore_clipboard(before)

    other = target(SENTENCE)
    desk.press(*keys)
    index, text = wait_for(report, "text")
    check("reads the highlight from another program", text == SENTENCE, text)
    after = desk.save_clipboard()
    check("puts the clipboard back", all(after.get(k, b"")[: len(x)] == x for k, x in before.items()), list(after))
    began = time.monotonic()
    index, spoken = wait_for(report, "speaking", index or 0, 60)
    took = time.monotonic() - began
    check("the voice speaks at once, without internet", index is not None and took < 3, f"{took:.1f} s, {spoken}")
    counts = {f"#{r:02x}{g:02x}{b:02x}": n for n, (r, g, b) in screenshot("bar.png").getcolors(1 << 24)}
    seen = {name: (counts.get(look["ground"], 0), counts.get(look["lit"], 0)) for name, look in sky.SKIES.items()}
    check("the hills and the play button are on the screen", any(a > 9000 and b > 400 for a, b in seen.values()), seen)
    index, _ = wait_for(report, "done", index or 0, 40)
    check("reads to the end", index is not None, _)

    # The highlight must survive, so that the same keys can be pressed again
    seen = len(report.read_text("utf-8").splitlines())
    desk.press(*keys)
    index, text = wait_for(report, "text", seen)
    check("leaves the highlight in place", text == SENTENCE, text)
    wait_for(report, "speaking", index or 0)
    seen = len(report.read_text("utf-8").splitlines())
    desk.press(*keys)
    wait_for(report, "text", seen)
    index, _ = wait_for(report, "done", seen, 6)
    check("pressing again stops", index is None)
    other.kill()

    empty = target("")
    seen = len(report.read_text("utf-8").splitlines())
    desk.press(*keys)
    index, text = wait_for(report, "text", seen)
    check("nothing highlighted is harmless", index is not None and text == "", text)
    empty.kill()

    arabic = target("قال لي صديقي إن الكتاب جميل جدا ويستحق القراءة.")
    seen = len(report.read_text("utf-8").splitlines())
    desk.press(*keys)
    index, text = wait_for(report, "needs-online", seen)
    check("asks before sending Arabic online", index is not None, text)
    arabic.kill()

    second = subprocess.Popen([sys.argv[1]])
    time.sleep(8)
    screenshot("second.png")
    check("the first copy is still running", aloud.poll() is None)
    second.kill()
    aloud.kill()
    aloud.wait()
    natural = folder / "natural.jsonl"
    (folder / "data" / "settings.json").write_text(json.dumps({"voice": "kokoro:af_heart"}))
    aloud = subprocess.Popen([sys.argv[1], "--report", str(natural)], env=os.environ | {"ALOUD_DATA": str(folder / "data")})
    wait_for(natural, "ready", seconds=60)
    other = target(SENTENCE)
    desk.press(*keys)
    index, _ = wait_for(natural, "text")
    began = time.monotonic()
    index, spoken = wait_for(natural, "speaking", index or 0, 60)
    check("the natural voice speaks without internet", index is not None, f"{time.monotonic() - began:.1f} s, {spoken}")
    index, _ = wait_for(natural, "done", index or 0, 40)
    check("the natural voice reads to the end", index is not None, _)
    other.kill()

    log = folder / "data" / "problems.log"
    errors = log.read_text() if log.exists() else ""
    check("no problems logged", "Traceback" not in errors, errors[-600:].replace("\n", " | "))
    aloud.kill()
    sys.exit(not all(results))


main()
