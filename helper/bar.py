"""The small bar that shows what is being read, and the settings window."""
import tkinter as tk
from tkinter import font as fonts
from tkinter import ttk

from app.voices import KOKORO_VOICES

PAGE, INK, SOFT, LINE, BLUE = "#ffffff", "#161b26", "#596275", "#d5dbe6", "#1d3fbb"
SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2]
VOICES = {f"kokoro:{key}": f"{name}, {'British' if key[0] == 'b' else 'American'}" for key, name in KOKORO_VOICES.items()} | {
    "edge:en-US-AvaMultilingualNeural": "Ava, online",
    "edge:en-US-AndrewMultilingualNeural": "Andrew, online",
}


class Bar:
    def __init__(self, root: tk.Tk, desk, on) -> None:
        """`on` holds what the buttons do: toggle, close, speed, settings."""
        self.root, self.desk = root, desk
        self.scale = root.winfo_fpixels("1i") / 96
        px = self.px = lambda n: round(n * self.scale)
        self.window = tk.Toplevel(root, bg=LINE)
        self.window.withdraw()
        self.window.overrideredirect(True)
        self.window.attributes("-topmost", True)
        self.width, self.height = px(500), px(60)
        inside = tk.Frame(self.window, bg=PAGE)
        inside.pack(fill="both", expand=True, padx=1, pady=1)
        self.font = fonts.Font(family="Segoe UI", size=11)
        small = fonts.Font(family="Segoe UI", size=10)

        self.play = tk.Canvas(inside, width=px(38), height=px(38), bg=PAGE, highlightthickness=0, cursor="hand2")
        self.play.pack(side="left", padx=(px(11), px(10)))
        self.play.bind("<Button-1>", lambda _: on["toggle"]())
        for label, action in (("\u2715", on["close"]), ("\u2699", on["settings"])):
            self._button(inside, label, small, action).pack(side="right", padx=(0, px(6)))
        self.speed = self._button(inside, "", small, on["speed"])
        self.speed.pack(side="right", padx=(0, px(2)))
        self.offer = tk.Label(inside, text="Allow", font=small, bg=BLUE, fg="#ffffff", padx=px(12), pady=px(5), cursor="hand2")
        self.words = tk.Label(inside, font=self.font, bg=PAGE, fg=INK, anchor="w")
        self.words.pack(side="left", fill="both", expand=True)
        for widget in (inside, self.words):
            widget.bind("<Button-1>", self._grab)
            widget.bind("<B1-Motion>", self._drag)
        left, _, right, bottom = desk.work_area()
        self.place = ((left + right - self.width) // 2, bottom - self.height - px(18))
        self._hide_later = None
        self.draw(False)

    def _button(self, parent, text, font, action):
        button = tk.Label(parent, text=text, font=font, bg=PAGE, fg=SOFT, padx=self.px(7), pady=self.px(6), cursor="hand2")
        button.bind("<Button-1>", lambda _: action())
        button.bind("<Enter>", lambda _: button.config(bg="#e6ebf7", fg=INK))
        button.bind("<Leave>", lambda _: button.config(bg=PAGE, fg=SOFT))
        return button

    def _grab(self, event):
        self._from = (event.x_root - self.window.winfo_x(), event.y_root - self.window.winfo_y())

    def _drag(self, event):
        self.place = (event.x_root - self._from[0], event.y_root - self._from[1])
        self.window.geometry(f"+{self.place[0]}+{self.place[1]}")

    def draw(self, playing: bool) -> None:
        c, px = self.play, self.px
        c.delete("all")
        c.create_oval(1, 1, px(37), px(37), fill=BLUE, outline=BLUE)
        if playing:
            for x in (13.5, 21):
                c.create_rectangle(px(x), px(12), px(x + 4), px(26), fill="white", outline="white")
        else:
            c.create_polygon(px(15), px(11), px(15), px(27), px(28), px(19), fill="white")

    def show(self, text: str, quiet: bool = False, offer=None, hide_after: float | None = None) -> None:
        if self._hide_later:
            self.root.after_cancel(self._hide_later)
            self._hide_later = None
        if offer:
            self.offer.bind("<Button-1>", lambda _: offer())
            self.offer.pack(side="right", padx=(0, self.px(6)), before=self.words)
        else:
            self.offer.pack_forget()
        self.words.config(text=self._fit(text, self.width - self.px(265 if offer else 180)), fg=SOFT if quiet else INK)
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
        rtl = any("\u0590" <= c <= "\u08ff" for c in text)
        self.words.config(justify="right" if rtl else "left", anchor="e" if rtl else "w")
        return "\n".join(lines)

    def hide(self) -> None:
        self._hide_later = None
        self.window.withdraw()


class SettingsWindow:
    def __init__(self, root, desk, settings: dict, shortcuts: list[str], change) -> None:
        """`change(name, value)` applies one setting and returns a message if it could not."""
        self.window = window = tk.Toplevel(root, padx=24, pady=20)
        window.title("Aloud settings")
        window.resizable(False, False)
        self.note = tk.StringVar()

        def choice(row, label, name, options: dict):
            ttk.Label(window, text=label).grid(row=row, column=0, sticky="w", pady=6, padx=(0, 18))
            box = ttk.Combobox(window, values=list(options.values()), state="readonly", width=28)
            box.set(options.get(settings[name], ""))
            box.grid(row=row, column=1, sticky="w", pady=6)

            def picked(_):
                self.note.set(change(name, list(options)[box.current()]) or "")
                box.set(options.get(settings[name], ""))
            box.bind("<<ComboboxSelected>>", picked)

        def tick(row, label, name, value):
            state = tk.BooleanVar(window, value)
            ttk.Checkbutton(window, text=label, variable=state, command=lambda: change(name, state.get())).grid(
                row=row, column=0, columnspan=2, sticky="w", pady=6)

        choice(0, "Shortcut", "shortcut", {s: s for s in shortcuts})
        choice(1, "English voice", "voice", VOICES)
        tick(2, "Use online voices for other languages", "online", settings["online"])
        ttk.Label(window, text="Online voices send the text to Microsoft. The others work on this computer.",
                  foreground=SOFT).grid(row=3, column=0, columnspan=2, sticky="w")
        tick(4, "Start Aloud when Windows starts", "startup", desk.starts_with_windows())
        ttk.Label(window, textvariable=self.note, foreground="#a8261c").grid(row=5, column=0, columnspan=2, sticky="w")
