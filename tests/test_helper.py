import json
import threading
import time
import types

import numpy as np
import pytest
import soundfile

from app import voices as v
from helper import reader as r

EDGE = [{"id": f"edge:{x}", "engine": "edge", "locale": x} for x in ("ar-AE", "ar-SA", "fr-CA", "fr-FR", "tr-TR")]


class FakeVoices:
    def __init__(self, folder, slow=0.0):
        self.kokoro = types.SimpleNamespace(start=lambda: None, state="ready", progress=0)
        self.folder, self.slow, self.said = folder, slow, []

    async def prepare(self, voice):
        pass

    async def all(self):
        return EDGE

    async def speak(self, text, voice):
        self.said.append((voice, text))
        path = self.folder / f"{len(self.said)}.flac"
        soundfile.write(path, np.zeros(int(v.RATE * (self.slow or 0.05)), np.float32), v.RATE)
        return path, voice


class FakeSpeaker(r.Speaker):
    def __init__(self):
        super().__init__(muted=True)
        self.playing = 0
        self.most = 0

    def play(self, audio, stopped):
        self.playing += 1
        self.most = max(self.most, self.playing)
        super().play(audio, stopped)
        self.playing -= 1


def make(tmp_path, slow=0.0, **settings):
    events, ended = [], threading.Event()

    def tell(kind, value):
        events.append((kind, value))
        if kind in ("done", "problem", "needs-online"):
            ended.set()
    reader = r.Reader({"voice": v.FALLBACK, "speed": 1, "online": False} | settings, tell, FakeSpeaker(), FakeVoices(tmp_path, slow))
    return reader, events, ended


def test_reads_every_sentence_in_order(tmp_path):
    reader, events, ended = make(tmp_path)
    reader.read("One is here. Two is here.\nThree is here. Four is here.")
    assert ended.wait(10)
    assert [x for kind, x in events if kind == "speaking"] == ["One is here.", "Two is here.", "Three is here.", "Four is here."]
    assert events[-1] == ("done", "") and reader.text == ""


def test_new_text_replaces_the_old_without_overlapping(tmp_path):
    reader, events, ended = make(tmp_path, slow=2)
    reader.read("The first text goes on. And on.")
    while not any(k == "speaking" for k, _ in events):
        time.sleep(0.01)
    reader.read("The second text.")
    assert ended.wait(10)
    assert [x for kind, x in events if kind == "speaking"] == ["The first text goes on.", "The second text."]
    assert reader.speaker.most == 1


def test_stop_works_while_paused(tmp_path):
    reader, events, _ = make(tmp_path, slow=2)
    reader.read("A long sentence. Another one.")
    while not any(k == "speaking" for k, _ in events):
        time.sleep(0.01)
    reader.pause(True)
    time.sleep(0.2)
    reader.stop()
    time.sleep(0.5)
    assert reader.speaker.playing == 0
    assert [k for k, _ in events].count("speaking") == 1


def test_private_text_never_goes_online_without_agreement(tmp_path):
    reader, events, ended = make(tmp_path)
    reader.read("قال لي صديقي إن الكتاب جميل جدا.")
    assert ended.wait(10)
    assert events[-1][0] == "needs-online" and reader.voices.said == []


def test_uses_a_voice_in_the_language_once_agreed(tmp_path):
    reader, events, ended = make(tmp_path, online=True)
    reader.read("قال لي صديقي إن الكتاب جميل جدا.")
    assert ended.wait(10)
    assert reader.voices.said[0][0] == "edge:ar-SA"
    assert r.pick_voice(EDGE, "fr") == "edge:fr-FR"
    assert r.pick_voice(EDGE, "xx") is None


def test_language_of_short_and_mixed_text():
    assert r.language_of("Bonjour", "Bonjour") == "en"
    french = "Le chat est assis devant la porte et regarde la pluie tomber sur le jardin."
    assert r.language_of(french, french) == "fr"
    english = "She opened the old book and read the first line: السلام عليكم ورحمة الله. Then she closed it."
    assert r.language_of("Then she closed it.", english) == "en"
    assert r.language_of("السلام عليكم ورحمة الله وبركاته", english) == "ar"


@pytest.mark.parametrize("speed", [0.75, 1.25, 2])
def test_speed_changes_length_but_not_pitch(speed):
    tone = np.sin(2 * np.pi * 220 * np.arange(v.RATE * 2) / v.RATE).astype(np.float32)
    out = r.stretch(tone, speed)
    assert abs(len(out) - len(tone) / speed) < 5
    middle = out[len(out) // 4: len(out) // 4 * 3]
    loudest = np.argmax(np.abs(np.fft.rfft(middle * np.hanning(len(middle))))) * v.RATE / len(middle)
    assert abs(loudest - 220) < 4
    assert 0.6 < np.sqrt(np.mean(middle**2)) < 0.8


def test_damaged_settings_fall_back(tmp_path):
    pytest.importorskip("tkinter")
    from helper.main import DEFAULTS, load_settings

    file = tmp_path / "settings.json"
    for content in ("", "[]", "{", json.dumps({"voice": "gone", "speed": 9})):
        file.write_text(content)
        assert load_settings(file) == DEFAULTS


def test_reports_the_hills_and_the_place(tmp_path):
    reader, events, ended = make(tmp_path)
    reader.read("One is here. Two is over there.")
    assert ended.wait(10)
    assert ("hills", [12, 18]) in events
    assert [x for kind, x in events if kind == "place"] == [0, 1]


def test_the_day_runs_from_dawn_to_night():
    from datetime import datetime

    from helper import sky

    assert [sky.sky_at(x / 10) for x in range(11)] == [
        "dawn", "dawn", "morning", "morning", "noon", "noon", "golden", "golden", "sunset", "night", "night"]
    assert sky.sky_at(0.5, "night") == "night" and sky.sky_at(0.95, "day") == "morning"
    assert sky.sky_at(sky.time_now(datetime(2026, 1, 1, 23))) == "night"
    for lengths in ([], [5], [3] * 4000):
        assert sky.draw_hills(300, 40, 90, lengths, 0.5, "dawn").size == (300, 90)
    assert sky.icon().size == (256, 256)


def test_the_quick_voice_is_the_first_choice_and_must_be_installed(tmp_path):
    import asyncio

    pytest.importorskip("tkinter")
    from helper.main import load_settings

    assert load_settings(tmp_path / "none.json")["voice"] == "quick:kristin"
    with pytest.raises(v.VoiceError):
        asyncio.run(v.Voices().speak("Hello.", "quick:nobody"))


def test_resampling_keeps_pitch_and_loudness():
    tone = np.sin(2 * np.pi * 440 * np.arange(22050) / 22050).astype(np.float32)
    out = v.resample(tone, 22050)
    assert len(out) == v.RATE and np.argmax(np.abs(np.fft.rfft(out))) == 440 and 0.95 < out.max() < 1.05


def test_prices_and_years_are_said_the_way_people_say_them():
    from app.text import for_speech

    for written, spoken in {
        "It cost $1,250 in 1998.": "It cost 1250 dollars in 19 98.",
        "£3.2 million or $4.50 or €1": "3.2 million pounds or 4 dollars and 50 cents or 1 euro",
        "From 2005 to 1900, 10-12 of 45,000": "From 2005 to 19 hundred, 10 to 12 of 45000",
        "$2,000": "2000 dollars",
    }.items():
        assert for_speech(written, "en") == spoken
    assert for_speech("$1,250", "de") == "$1,250"
