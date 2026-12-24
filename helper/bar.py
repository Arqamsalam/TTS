"""The small landscape that shows what is being read, and the settings window."""
import tkinter as tk
from tkinter import font as fonts
from tkinter import ttk

from PIL import ImageTk

from app.voices import KOKORO_VOICES, QUICK_VOICES

from . import sky

SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2]
VOICES = {f"quick:{key}": f"{name}, starts instantly" for key, name in QUICK_VOICES.items()} | {
    f"kokoro:{key}": f"{name}, natural, {'British' if key[0] == 'b' else 'American'}" for key, name in KOKORO_VOICES.items()
} | {
    "edge:en-US-AvaMultilingualNeural": "Ava, online",
    "edge:en-US-AndrewMultilingualNeural": "Andrew, online",
}
SKY_CHOICES = {"moving": "Moves with the text", "day": "Always day", "night": "Always night"}


class Bar:
    def __init__(self, root: tk.Tk, desk, on, settings: dict) -> None:
        """`on` holds what the buttons do: toggle, close, speed, settings."""
        self.root, self.desk, self.on, self.settings = root, desk, on, settings
        self.scale = root.winfo_fpixels("1i") / 96
        px = self.px = lambda n: round(n * self.scale)
        self.window = tk.Toplevel(root)
        self.window.withdraw()
        self.window.overrideredirect(True)
        self.window.attributes("-topmost", True)
        self.width, self.height, self.horizon, self.sun = px(540), px(118), px(56), px(20)
        self.canvas = tk.Canvas(self.window, width=self.width, height=self.height, highlightthickness=0, bd=0)
        self.canvas.pack()
        self.font = fonts.Font(family="Segoe UI", size=11)
        self.small = fonts.Font(family="Segoe UI", size=10)

        middle = (self.horizon + self.height) // 2
        self.middle = middle
        c = self.canvas
        self.items = {name: c.create_image(0, 0, anchor="nw") for name in ("sky", "sun", "hills")}
        self.items["play"] = c.create_image(px(12), middle - px(20), anchor="nw")
        self.items["offer"] = c.create_image(0, 0, anchor="nw", state="hidden")
        self.items["offer-text"] = c.create_text(0, middle, text="Allow", font=self.small, fill="#1f1430", state="hidden")
        self.items["words"] = c.create_text(px(64), middle, font=self.font, anchor="w")
        # Where each button is: left and right edge, measured along the bar
        self.places = {"toggle": (px(8), px(58))}
        right = self.width - px(8)
        for name, label, wide in (("close", "\u2715", 32), ("settings", "\u2699", 32), ("speed", "", 48)):
            self.places[name] = (right - px(wide), right)
            self.items[name] = c.create_text(right - px(wide) // 2, middle, text=label, font=self.small)
            right -= px(wide)
        self.right = right
        self._pictures: dict = {}
        self._offer = None
        self._hover = None
        self._hide_later = None
        self._gliding = None
        self._sun_at = 0.0
        self._state = None
        self.playing, self.lengths, self.share, self.time = False, [40, 80, 60, 100, 50, 90, 70], 0.0, sky.time_now()
        c.bind("<Button-1>", self._click)
        c.bind("<B1-Motion>", self._drag)
        c.bind("<Motion>", self._move)
        c.bind("<Leave>", lambda _: self._light(None))
        left, _, edge, bottom = desk.work_area()
        self.place = ((left + edge - self.width) // 2, bottom - self.height - px(18))
        self._sun_at = self.time
        self.paint()

    # --- the picture -------------------------------------------------------------

    @property
    def look(self) -> dict:
        return sky.SKIES[self.name]

    @property
    def name(self) -> str:
        return sky.sky_at(self.time, self.settings["sky"])

    def _show_picture(self, item: str, picture) -> None:
        self._pictures[item] = ImageTk.PhotoImage(picture, master=self.root)  # kept, or Tk would lose it
        self.canvas.itemconfig(self.items[item], image=self._pictures[item])

    def paint(self) -> None:
        name, state = self.name, self._state or (None,) * 2
        if state[0] != name:
            self._show_picture("sky", sky.draw_sky(self.width, self.horizon, name))
            self._show_picture("sun", sky.draw_sun(self.sun, name))
        if state != (name, self.playing):
            self._show_picture("play", sky.draw_play(self.px(40), name, self.playing))
        self._state = (name, self.playing)
        self._show_picture("hills", sky.draw_hills(self.width, self.horizon, self.height, self.lengths, self.share, name))
        self.window.config(bg=self.look["ground"])
        self._light(self._hover)
        self._glide()

    def _sun_x(self, time: float) -> float:
        return self.sun + time * (self.width - 2 * self.sun)

    def _glide(self) -> None:
        """Let the sun roll to its new place instead of jumping there."""
        if self._gliding:
            self.root.after_cancel(self._gliding)
            self._gliding = None
        rest = self.time - self._sun_at
        self._sun_at = self.time if abs(rest) < 0.002 else self._sun_at + rest * 0.2
        x = self._sun_x(self._sun_at)
        y = sky.sun_height(self._sun_at) * self.horizon
        self.canvas.coords(self.items["sun"], round(x - self.sun), round(y - self.sun))
        if self._sun_at != self.time:
            self._gliding = self.root.after(33, self._glide)

    def set_text(self, lengths: list[int]) -> None:
        self.lengths, self.share, self.time = lengths, 0.0, 0.0

    def set_place(self, index: int) -> None:
        count = len(self.lengths)
        self.time = index / (count - 1) if count > 1 else 0.4
        self.share = self._sun_x(self.time) / self.width
        self.paint()

    def draw(self, playing: bool) -> None:
        self.playing = playing
        self.paint()

    # --- the mouse ---------------------------------------------------------------

    def _button_at(self, event) -> str | None:
        if event.y < self.horizon:
            return None
        return next((n for n, (left, right) in self.places.items() if left <= event.x < right and (n != "offer" or self._offer)), None)

    def _light(self, name: str | None) -> None:
        self._hover = name
        self.canvas.config(cursor="hand2" if name else "")
        for other in ("close", "settings", "speed"):
            self.canvas.itemconfig(self.items[other], fill=self.look["lit" if other == name else "pale"])

    def _move(self, event) -> None:
        name = self._button_at(event)
        if name != self._hover:
            self._light(name)

    def _click(self, event) -> None:
        self._from = (event.x_root - self.window.winfo_x(), event.y_root - self.window.winfo_y())
        name = self._button_at(event)
        self._grabbed = name is None
        if name == "offer":
            self._offer()
        elif name:
            self.on[name]()

    def _drag(self, event) -> None:
        if self._grabbed:
            self.place = (event.x_root - self._from[0], event.y_root - self._from[1])
            self.window.geometry(f"+{self.place[0]}+{self.place[1]}")

    # --- the words ------------------------------------------------------------------

    def show(self, text: str, quiet: bool = False, offer=None, hide_after: float | None = None) -> None:
        if self._hide_later:
            self.root.after_cancel(self._hide_later)
            self._hide_later = None
        px, c = self.px, self.canvas
        self._offer = offer
        end = self.right - px(8)
        for item in ("offer", "offer-text"):
            c.itemconfig(self.items[item], state="normal" if offer else "hidden")
        if offer:
            self.places["offer"] = (end - px(70), end)
            self._show_picture("offer", sky.draw_pill(px(70), px(32), self.look["lit"]))
            c.coords(self.items["offer"], end - px(70), self.middle - px(16))
            c.coords(self.items["offer-text"], end - px(35), self.middle)
            end -= px(80)
        rtl = any("\u0590" <= ch <= "\u08ff" for ch in text)
        c.coords(self.items["words"], end if rtl else px(64), self.middle)
        c.itemconfig(self.items["words"], text=self._fit(text, end - px(64)), anchor="e" if rtl else "w", justify="right" if rtl else "left",
                     fill=sky.mix(self.look["pale"], self.look["ground"], 0.78) if quiet else self.look["pale"])
        if self.window.state() == "withdrawn":
            self.window.geometry(f"{self.width}x{self.height}+{self.place[0]}+{self.place[1]}")
            self.window.update_idletasks()
            self.desk.never_take_focus(self.window.winfo_id())
            self.window.deiconify()
        if hide_after:
            self._hide_later = self.root.after(int(hide_after * 1000), self.hide)

    def _fit(self, text: str, width: int) -> str:
        """Two short lines at most, with an ellipsis if there is more."""
        lines, words = [""], text.split()
        while words:
            longer = f"{lines[-1]} {words[0]}".strip()
            if self.font.measure(longer) <= width or not lines[-1]:
                lines[-1] = longer
                words.pop(0)
            elif len(lines) == 1:
                lines.append("")
            else:
                lines[-1] += "\u2026"
                break
        for i, line in enumerate(lines):
            while self.font.measure(line) > width and len(line) > 1:
                line = line.rstrip("\u2026")[:-1] + "\u2026"
            lines[i] = line
        return "\n".join(lines)

    def set_speed(self, speed: float) -> None:
        self.canvas.itemconfig(self.items["speed"], text=f"{speed:g}\u00d7")

    def hide(self) -> None:
        self._hide_later = None
        self.window.withdraw()


class SettingsWindow:
    def __init__(self, root, desk, settings: dict, shortcuts: list[str], change) -> None:
        """`change(name, value)` applies one setting and returns a message if it could not."""
        name = sky.sky_at(sky.time_now(), settings["sky"])
        look = sky.SKIES[name]
        px = lambda n: round(n * root.winfo_fpixels("1i") / 96)  # noqa: E731
        self.window = window = tk.Toplevel(root, bg=look["page"])
        window.title("Aloud settings")
        window.resizable(False, False)
        self.note = tk.StringVar()

        wide, tall = px(470), px(110)
        self._sky = ImageTk.PhotoImage(sky.draw_sky(wide, tall, name), master=root)
        self._sun = ImageTk.PhotoImage(sky.draw_sun(px(38), name), master=root)
        self._hills = ImageTk.PhotoImage(sky.draw_hills(wide, tall, tall, [30, 80, 50, 110, 60, 95, 40], 0, name), master=root)
        top = tk.Canvas(window, width=wide, height=tall, highlightthickness=0, bd=0)
        for picture, x, y in ((self._sky, 0, 0), (self._sun, wide - px(130), px(2)), (self._hills, 0, 0)):
            top.create_image(x, y, image=picture, anchor="nw")
        top.create_text(px(24), px(30), text="Aloud", anchor="w", fill=look["ink"], font=("Georgia", 19, "bold"))
        top.pack()

        body = tk.Frame(window, bg=look["page"], padx=px(24), pady=px(16))
        body.pack(fill="both")
        plain = {"bg": look["page"], "fg": look["ink"], "font": ("Segoe UI", 10)}
        soft = sky.mix(look["ink"], look["page"], 0.76)

        def choice(row, label, name, options: dict):
            tk.Label(body, text=label, **plain).grid(row=row, column=0, sticky="w", pady=px(6), padx=(0, px(18)))
            box = ttk.Combobox(body, values=list(options.values()), state="readonly", width=32, font=("Segoe UI", 10))
            box.set(options.get(settings[name], ""))
            box.grid(row=row, column=1, sticky="w", pady=px(6))

            def picked(_):
                self.note.set(change(name, list(options)[box.current()]) or "")
                box.set(options.get(settings[name], ""))
            box.bind("<<ComboboxSelected>>", picked)

        def tick(row, label, name, value):
            state = tk.BooleanVar(window, value)
            box = tk.Checkbutton(body, text=label, variable=state, command=lambda: change(name, state.get()), **plain,
                                 selectcolor=look["page"], activebackground=look["page"], activeforeground=look["ink"], highlightthickness=0, bd=0)
            box.state = state  # kept, or the tick would be lost
            box.grid(row=row, column=0, columnspan=2, sticky="w", pady=px(6))

        choice(0, "Shortcut", "shortcut", {s: s for s in shortcuts})
        choice(1, "English voice", "voice", VOICES)
        choice(2, "Sky", "sky", SKY_CHOICES)
        tick(3, "Use online voices for other languages", "online", settings["online"])
        tk.Label(body, text="Online voices send the text to Microsoft. The others work on this computer.",
                 **plain | {"fg": soft, "font": ("Segoe UI", 9)}).grid(row=4, column=0, columnspan=2, sticky="w")
        tick(5, "Start Aloud when Windows starts", "startup", desk.starts_with_windows())
        tk.Label(body, textvariable=self.note, **plain | {"fg": "#ffa598" if name == "night" else "#9c1f16"}).grid(
            row=6, column=0, columnspan=2, sticky="w")
