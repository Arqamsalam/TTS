"""Aloud for Windows: highlight text in any program, press the shortcut, and listen."""
import argparse
import json
import logging
import os
import queue
import shutil
import sys
import tkinter as tk
from pathlib import Path

from app import voices as v

from . import sky
from .bar import SKY_CHOICES, SPEEDS, VOICES, Bar, SettingsWindow
from .reader import Reader, Speaker

DEFAULTS = {"shortcut": "Ctrl+Alt+A", "voice": "quick:kristin", "speed": 1, "online": False, "sky": "moving"}


def load_settings(file: Path) -> dict:
    try:
        saved = json.loads(file.read_text("utf-8"))
    except (OSError, ValueError):
        saved = {}
    settings = DEFAULTS | {k: saved[k] for k in DEFAULTS if k in saved} if isinstance(saved, dict) else dict(DEFAULTS)
    if settings["voice"] not in VOICES:
        settings["voice"] = DEFAULTS["voice"]
    if settings["speed"] not in SPEEDS:
        settings["speed"] = 1
    if settings["sky"] not in SKY_CHOICES:
        settings["sky"] = "moving"
    return settings


class Helper:
    def __init__(self, root: tk.Tk, desk, folder: Path, speaker=None, voices=None, report=None) -> None:
        self.root, self.desk, self.report = root, desk, report or (lambda *_: None)
        self.file = folder / "settings.json"
        self.settings = load_settings(self.file)
        self.events: queue.Queue = queue.Queue()  # other threads leave messages here; only this one touches windows
        tell = lambda *event: self.events.put(event)  # noqa: E731
        self.reader = Reader(self.settings, tell, speaker, voices)
        self.shortcut = desk.Shortcut(lambda: tell("pressed", ""), lambda text: tell("text", text))
        self.bar = Bar(root, desk, {"toggle": self.toggle, "close": self.close, "speed": self.faster, "settings": self.open_settings}, self.settings)
        self.bar.set_speed(self.settings["speed"])
        self.last = ""
        self.settings_window = None
        self._waiting = False

    def start(self) -> None:
        wanted = self.settings["shortcut"]
        for shortcut in [wanted, *(s for s in self.desk.SHORTCUTS if s != wanted)]:
            if self.shortcut.use(shortcut):
                self.settings["shortcut"] = shortcut
                self.bar.show(f"Highlight text in any program, then press {shortcut}")
                break
        else:
            self.bar.show("Every shortcut is taken by other programs. Close some and start Aloud again.")
        self.report("ready", self.settings["shortcut"])
        self.reader.prepare()
        self.root.after(30, self.poll)

    def save(self) -> None:
        self.file.parent.mkdir(parents=True, exist_ok=True)
        self.file.write_text(json.dumps(self.settings), "utf-8")

    # --- what happens ---------------------------------------------------------

    def poll(self) -> None:
        try:
            while True:
                kind, value = self.events.get_nowait()
                if kind == "run":
                    value()
                    continue
                self.report(kind, value)
                getattr(self, "on_" + kind.replace("-", "_"))(value)
        except queue.Empty:
            pass
        kokoro = self.reader.voices.kokoro
        if self._waiting and kokoro.state == "downloading":
            self.bar.show(f"Downloading the voice {kokoro.progress:.0%}. This happens once." if kokoro.progress
                          else "Waking the voice\u2026", quiet=True)
        self.root.after(30, self.poll)

    def on_pressed(self, _) -> None:
        self._was_playing = bool(self.reader.text) and not self.reader.paused
        if self.reader.text:
            self.reader.pause(True)  # quiet at once, while the new text is being fetched

    def on_text(self, text: str) -> None:
        text = text.strip()
        if self.reader.text and (not text or text == self.reader.text):
            if self._was_playing:
                self.close()  # the same highlight again, or none, means stop
            else:
                self.toggle()
        elif text:
            self.read(text)
        else:
            self.bar.show("Nothing was copied. Highlight some text first. Some books do not allow copying.", hide_after=7)

    def read(self, text: str) -> None:
        self.last = text
        self.bar.draw(True)
        self.reader.read(text)

    def on_hills(self, lengths: list[int]) -> None:
        if self.reader.text and lengths:
            self.bar.set_text(lengths)

    def on_place(self, index: int) -> None:
        if self.reader.text:
            self.bar.set_place(index)

    def on_sentence(self, sentence: str) -> None:
        if self.reader.text:
            self._waiting = True
            self.bar.show(sentence, quiet=True)

    def on_speaking(self, sentence: str) -> None:
        if self.reader.text:
            self._waiting = False
            self.bar.show(sentence)

    def _finished(self) -> bool:
        """False if something newer is already being read."""
        if self.reader.text:
            return False
        self._waiting = False
        self.bar.draw(False)
        return True

    def on_done(self, _) -> None:
        if self._finished():
            self.bar.show("Finished", quiet=True, hide_after=3)

    def on_problem(self, message: str) -> None:
        if self._finished():
            self.bar.show(message, hide_after=9)

    def on_needs_online(self, _) -> None:
        if self._finished():
            self.bar.show("Only an online voice reads this. Send the text to Microsoft?", offer=self.allow_online)

    # --- the buttons ------------------------------------------------------------

    def allow_online(self) -> None:
        self.change("online", True)
        self.read(self.last)

    def toggle(self) -> None:
        if self.reader.text:
            self.reader.pause(not self.reader.paused)
            self.bar.draw(not self.reader.paused)
        elif self.last:
            self.read(self.last)

    def close(self) -> None:
        self.reader.stop()
        self._waiting = False
        self.bar.draw(False)
        self.bar.hide()

    def faster(self) -> None:
        speed = SPEEDS[(SPEEDS.index(self.settings["speed"]) + 1) % len(SPEEDS)]
        self.change("speed", speed)
        self.bar.set_speed(speed)

    def open_settings(self) -> None:
        if self.settings_window and self.settings_window.window.winfo_exists():
            self.settings_window.window.lift()
        else:
            self.settings_window = SettingsWindow(self.root, self.desk, self.settings, self.desk.SHORTCUTS, self.change)
        self.settings_window.window.focus_force()

    def change(self, name: str, value) -> str | None:
        if name == "startup":
            self.desk.start_with_windows(value)
            return None
        if name == "shortcut" and not self.shortcut.use(value):
            self.shortcut.use(self.settings["shortcut"])
            return "Another program already uses that shortcut."
        self.settings[name] = value
        self.save()
        if name == "voice":
            self.reader.prepare()
        if name == "sky":
            self.bar.paint()
        return None

    def quit(self) -> None:
        self.reader.stop()
        self.shortcut.stop()
        self.root.quit()


def tray(helper: Helper):
    import pystray

    later = lambda action: lambda *_: helper.events.put(("run", action))  # noqa: E731
    icon = pystray.Icon("Aloud", sky.icon(), "Aloud", pystray.Menu(
        pystray.MenuItem("Settings", later(helper.open_settings), default=True),
        pystray.MenuItem("Stop reading", later(helper.close)),
        pystray.MenuItem("Quit Aloud", later(helper.quit)),
    ))
    icon.run_detached()
    return icon


def main() -> None:
    if sys.platform != "win32":
        sys.exit("This part of Aloud works on Windows only for now.")
    from . import windows as desk

    options = argparse.ArgumentParser()
    options.add_argument("--report", help="for testing: write what happens to this file and play no sound")
    options = options.parse_args()

    desk.sharp_text()
    root = tk.Tk()
    root.withdraw()
    if not desk.only_copy():
        from tkinter import messagebox

        messagebox.showinfo("Aloud", "Aloud is already running. Look for its icon near the clock.")
        return

    folder = Path(os.environ.get("ALOUD_DATA") or Path(os.environ["LOCALAPPDATA"]) / "Aloud")
    folder.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(filename=folder / "problems.log", filemode="w", level=logging.WARNING)
    v.DATA = folder
    if hasattr(sys, "_MEIPASS"):  # the installed program brings its voices along
        v.BUILT_IN = Path(sys._MEIPASS) / "voices"
        shutil.rmtree(folder / "kokoro", ignore_errors=True)  # what earlier versions downloaded
    # Sound made from private text should not stay behind, so this is emptied at both ends.
    v.CACHE = folder / "sound"
    shutil.rmtree(v.CACHE, ignore_errors=True)

    report = None
    if options.report:
        def report(kind, value):
            with open(options.report, "a", encoding="utf-8") as file:
                file.write(json.dumps([kind, value]) + "\n")

    from PIL import ImageTk

    root.iconphoto(True, ImageTk.PhotoImage(sky.icon().resize((64, 64)), master=root))
    helper = Helper(root, desk, folder, Speaker(muted=bool(options.report)), report=report)
    icon = tray(helper)
    helper.start()
    root.mainloop()
    icon.stop()
    shutil.rmtree(v.CACHE, ignore_errors=True)

