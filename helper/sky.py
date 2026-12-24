"""The look shared with the website: every text is a day, from sunrise to the stars, over hills made of the text."""
import math
from datetime import datetime

from PIL import Image, ImageDraw

SHARP = 3  # drawn larger and then reduced, for smooth edges
_PARTS = ("until", "page", "ink", "sky1", "sky2", "hill0", "hill1", "ground", "pale", "lit", "sun")
SKIES = {
    name: dict(zip(_PARTS, values)) for name, values in {
        "dawn": (0.14, "#fbf0f1", "#241a45", "#c9cff2", "#ffd5c6", "#b18fbd", "#594685", "#30275a", "#f1e9ff", "#ffc9a3", "#ff7350"),
        "morning": (0.32, "#f5faea", "#0d3029", "#a4e4d1", "#f7f5bb", "#67c09a", "#1a6a55", "#0b4035", "#e6f8dc", "#ffe26b", "#ffb20f"),
        "noon": (0.54, "#ecfaf6", "#07303a", "#63cfe0", "#dcfbe6", "#39b18c", "#0b6163", "#063e45", "#dcf9f2", "#fff07a", "#ffe640"),
        "golden": (0.74, "#fff6df", "#3c1d08", "#ffc650", "#fff0ba", "#f08f33", "#93400f", "#5a220c", "#fff0cf", "#ffd765", "#fffbea"),
        "sunset": (0.9, "#ffece6", "#38103f", "#f58ca8", "#ffc986", "#cc3f6d", "#7d2061", "#40124b", "#ffe3e6", "#ffcf6b", "#ffe066"),
        "night": (math.inf, "#07191b", "#e4f4ec", "#05161a", "#195552", "#20706a", "#0e3a39", "#082426", "#d9f1e6", "#ffd98a", "#fff2c9"),
    }.items()
}


def sky_at(time: float, choice: str = "moving") -> str:
    if choice != "moving":
        return {"day": "morning"}.get(choice, "night")
    return next(name for name, sky in SKIES.items() if time < sky["until"])


def time_now(now: datetime | None = None) -> float:
    now = now or datetime.now()
    hour = now.hour + now.minute / 60
    return 0.95 if hour < 5.5 or hour > 20 else (hour - 5.5) / 14.5 * 0.9


def mix(a: str, b: str, share: float) -> str:
    pairs = ((int(a[i: i + 2], 16), int(b[i: i + 2], 16)) for i in (1, 3, 5))
    return "#" + "".join(f"{round(x * share + y * (1 - share)):02x}" for x, y in pairs)


def sun_height(time: float) -> float:
    """How far down the sky the sun stands, as a share of it."""
    return 0.3 if time >= 0.9 else 0.46 - 0.16 * math.sin(math.pi * time / 0.9)


def draw_sky(width: int, height: int, name: str) -> Image.Image:
    sky = SKIES[name]
    image = Image.new("RGB", (1, height))
    for y in range(height):
        image.putpixel((0, y), tuple(int(mix(sky["sky2"], sky["sky1"], y / height)[i: i + 2], 16) for i in (1, 3, 5)))
    image = image.resize((width, height))
    if name == "night":
        draw = ImageDraw.Draw(image)
        for k in range(width // 14):
            x, y = (k * 97 + 31) % width, (k * k * 13 + 7) % max(1, int(height * 0.7))
            draw.point((x, y), "#ffffff" if k % 3 else "#ffe9b8")
    return image


def draw_sun(size: int, name: str) -> Image.Image:
    """The disc in the middle third of a picture three discs wide, with its glow around it."""
    big = size * SHARP
    image = Image.new("RGBA", (big * 2, big * 2))
    colour = tuple(int(SKIES[name]["sun"][i: i + 2], 16) for i in (1, 3, 5))
    for radius, strength in ((0.86, 44), (0.67, 90), (0.5, 255)):
        layer = Image.new("RGBA", image.size)
        ImageDraw.Draw(layer).ellipse([big - big * radius, big - big * radius, big + big * radius, big + big * radius], fill=(*colour, strength))
        image = Image.alpha_composite(image, layer)
    return image.resize((size * 2, size * 2), Image.LANCZOS)


def _ridge(lengths: list[int], count: int, shift: int, spread: int) -> list[float]:
    """Heights from 0 to 1, taken from how long the sentences are."""
    peak = max(lengths)
    raw = []
    for k in range(count + 1):
        start = min(len(lengths) - 1, k * len(lengths) // (count + 1))
        part = lengths[start: max(start + 1, (k + 1) * len(lengths) // (count + 1))]
        raw.append(sum(part) / len(part) / peak)
    smooth = []
    for k in range(count + 1):
        near = [raw[(j + shift) % len(raw)] for j in range(k - spread, k + spread + 1)]
        smooth.append(sum(near) / len(near) + 0.13 * math.sin(k * 0.55 + shift) + 0.1 * math.sin(k * 0.23 + shift * 2))
    return smooth


def draw_hills(width: int, horizon: int, height: int, lengths: list[int], share: float, name: str) -> Image.Image:
    """Three ranges and the ground below them. The part of the front one already walked is lit."""
    sky, big = SKIES[name], (width * SHARP, height * SHARP)
    image = Image.new("RGBA", big)
    draw = ImageDraw.Draw(image)
    count = max(12, width // 16)
    lengths = lengths or [1]
    for colour, base, tall, shift, spread in (("hill0", 0.86, 0.3, 9, 3), ("hill1", 0.95, 0.3, 4, 2), ("ground", 1.06, 0.36, 0, 2)):
        ridge = _ridge(lengths, count, shift, spread)
        points = []
        for x in range(0, big[0] + SHARP * 2, SHARP * 2):
            k = min(count - 1e-6, x / big[0] * count)
            ease = (1 - math.cos((k % 1) * math.pi)) / 2
            rise = ridge[int(k)] * (1 - ease) + ridge[int(k) + 1] * ease
            points.append((x, (base - tall * rise) * horizon * SHARP))
        draw.polygon([*points, (big[0], big[1]), (0, big[1])], fill=sky[colour])
        if colour == "ground":
            walked = [p for p in points if p[0] <= share * big[0]]
            if len(walked) > 1:
                draw.line(walked, fill=sky["lit"], width=round(2.4 * SHARP), joint="curve")
    return image.resize((width, height), Image.LANCZOS)


def draw_pill(width: int, height: int, colour: str) -> Image.Image:
    image = Image.new("RGBA", (width * SHARP, height * SHARP))
    ImageDraw.Draw(image).rounded_rectangle((0, 0, width * SHARP - 1, height * SHARP - 1), height * SHARP // 2, fill=colour)
    return image.resize((width, height), Image.LANCZOS)


def draw_play(size: int, name: str, playing: bool) -> Image.Image:
    image = draw_pill(size, size, SKIES[name]["lit"]).resize((size * SHARP, size * SHARP), Image.LANCZOS)
    draw, s = ImageDraw.Draw(image), size * SHARP
    if playing:
        for x in (0.36, 0.54):
            draw.rounded_rectangle((s * x, s * 0.31, s * (x + 0.1), s * 0.69), s * 0.02, fill="#1f1430")
    else:
        draw.polygon([(s * 0.4, s * 0.29), (s * 0.4, s * 0.71), (s * 0.73, s * 0.5)], fill="#1f1430")
    return image.resize((size, size), Image.LANCZOS)


def icon() -> Image.Image:
    """The same picture as the website's icon."""
    side = 256
    s = side * SHARP / 32
    image = Image.new("RGBA", (side * SHARP, side * SHARP), "#ffc650")
    draw = ImageDraw.Draw(image)
    draw.ellipse((12 * s, 6.5 * s, 26 * s, 20.5 * s), fill="#fffbea")
    for colour, curves in (("#f08f33", ((0, 19, 6, 14, 11, 15, 16, 18), (16, 18, 21, 21, 26, 20, 32, 15))),
                           ("#5a220c", ((0, 25, 5, 21, 9, 21, 14, 24), (14, 24, 19, 27, 26, 26, 32, 21)))):
        points = []
        for curve in curves:
            for step in range(41):
                t = step / 40
                parts = ((1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3)
                points.append(tuple(s * sum(part * curve[i * 2 + axis] for i, part in enumerate(parts)) for axis in (0, 1)))
        draw.polygon([*points, (32 * s, 32 * s), (0, 32 * s)], fill=colour)
    mask = Image.new("L", image.size)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, *image.size), 8 * s, fill=255)
    image.putalpha(mask)
    return image.resize((side, side), Image.LANCZOS)
