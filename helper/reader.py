"""Reads text aloud: picks a voice for each sentence, prepares a few ahead, and plays them."""
import asyncio
import threading
import time

import numpy as np
import soundfile

from app import text as t
from app import voices as v

AHEAD = 2
GAP = np.zeros(int(v.RATE * 0.18), np.float32)
# Where a language is spoken in many countries, the accent most listeners expect.
_HOME = {"ar": "ar-SA", "en": "en-US", "es": "es-ES", "pt": "pt-BR", "zh": "zh-CN", "ur": "ur-PK", "bn": "bn-BD", "ta": "ta-IN", "sw": "sw-KE"}


class NeedsOnline(Exception):
    """Only an online voice can read this, and the listener has not agreed to that yet."""


def language_of(sentence: str, whole: str) -> str:
    if not t.mostly_latin(sentence):
        return t.detect_language(sentence)
    if len(whole) < 40:
        return "en"  # too short to tell apart from its neighbours
    return t.detect_language(whole) if t.mostly_latin(whole) else "en"


def pick_voice(voices: list[dict], language: str) -> str | None:
    fitting = [x for x in voices if x["engine"] == "edge" and x["locale"].split("-")[0] == language]
    home = _HOME.get(language, f"{language}-{language.upper()}")
    fitting.sort(key=lambda x: x["locale"] != home)
    return fitting[0]["id"] if fitting else None


def stretch(audio: np.ndarray, speed: float) -> np.ndarray:
    """Play faster or slower at the same pitch, by overlapping short pieces where they match best."""
    size, seek = 1024, 256
    step = size // 2
    if speed == 1 or len(audio) < size * 3:
        return audio
    window = np.hanning(size + 1)[:-1].astype(np.float32)
    source = np.concatenate([np.zeros(seek, np.float32), audio, np.zeros(size * 2 + seek, np.float32)])
    count = int(len(audio) / speed / step) + 1
    out = np.zeros(count * step + size, np.float32)
    at = seek
    for i in range(count):
        out[i * step: i * step + size] += source[at: at + size] * window
        natural = source[at + step: at + step + size]  # what would follow if nothing were cut
        target = int((i + 1) * step * speed) + seek
        area = source[target - seek: target + seek + size]
        if len(area) < size + 2 * seek or len(natural) < size:
            break
        at = target - seek + int(np.argmax(np.correlate(area, natural, "valid")))
    return out[: int(len(audio) / speed)]


class Speaker:
    """Plays audio in small pieces so that pausing and stopping are immediate."""

    def __init__(self, muted: bool = False) -> None:
        self.muted = muted
        self._go = threading.Event()
        self._go.set()
        self._stream = None

    def open(self) -> None:
        if not self.muted:
            import sounddevice

            self._stream = sounddevice.OutputStream(samplerate=v.RATE, channels=1, dtype="float32")
            self._stream.start()

    def close(self) -> None:
        if self._stream:
            self._stream.close()
            self._stream = None

    def pause(self, on: bool) -> None:
        self._go.clear() if on else self._go.set()

    def play(self, audio: np.ndarray, stopped: threading.Event) -> None:
        for start in range(0, len(audio), v.RATE // 20):
            while not self._go.wait(0.05):
                if stopped.is_set():
                    return
            if stopped.is_set():
                return
            if self._stream:
                self._stream.write(audio[start: start + v.RATE // 20].reshape(-1, 1))
            else:
                time.sleep(0.05)


class Reader:
    """Lives on its own thread. `tell(kind, value)` reports back and is called from that thread."""

    def __init__(self, settings: dict, tell, speaker: Speaker | None = None, voices=None) -> None:
        self.settings, self.tell = settings, tell
        self.speaker = speaker or Speaker()
        self.voices = voices or v.Voices()
        self.text = ""  # what is being read now, or nothing
        self.paused = False
        self._task = None
        self._stopped = threading.Event()
        self._loop = asyncio.new_event_loop()
        threading.Thread(target=self._loop.run_forever, daemon=True).start()

    def prepare(self) -> None:
        """Wake the chosen voice now, so that the first press does not have to wait for it."""
        asyncio.run_coroutine_threadsafe(self.voices.prepare(self.settings["voice"]), self._loop)

    def read(self, text: str) -> None:
        self.stop()
        self.text, self.paused = text, False
        self.speaker.pause(False)
        self._stopped = stopped = threading.Event()
        self._task = asyncio.run_coroutine_threadsafe(self._read(text, stopped), self._loop)

    def stop(self) -> None:
        self._stopped.set()
        self.text = ""
        if self._task:
            self._task.cancel()

    def pause(self, on: bool) -> None:
        self.paused = on
        self.speaker.pause(on)

    async def _audio(self, sentence: str, whole: str) -> np.ndarray:
        language = language_of(sentence, whole)
        voice = self.settings["voice"]
        if language != "en":
            if not self.settings["online"]:
                raise NeedsOnline
            voice = pick_voice(await self.voices.all(), language)
            if not voice:
                raise v.UnsupportedText("There is no voice for this language yet.")
        path, _ = await self.voices.speak(sentence, voice)
        audio, _ = await asyncio.to_thread(soundfile.read, path, dtype="float32")
        return audio

    async def _read(self, text: str, stopped: threading.Event) -> None:
        sentences = [s for s in t.split_sentences(text) if t.is_speakable(s)]
        waiting: dict[int, asyncio.Task] = {}
        lock = getattr(self, "_turn", None) or asyncio.Lock()
        self._turn = lock
        async with lock:  # the last reading must let go of the speaker first
            problem = None
            busy = asyncio.ensure_future(asyncio.to_thread(self.speaker.open))
            self.tell("hills", [len(s) for s in sentences])
            try:
                await asyncio.shield(busy)
                for i, sentence in enumerate(sentences):
                    for j in range(i, min(i + AHEAD + 1, len(sentences))):
                        if j not in waiting:
                            waiting[j] = asyncio.create_task(self._audio(sentences[j], text))
                    self.tell("place", i)
                    self.tell("sentence", sentence)
                    try:
                        audio = await waiting[i]
                    except v.UnsupportedText as error:
                        problem = ("problem", str(error))
                        continue
                    except NeedsOnline:
                        problem = ("needs-online", text)
                        continue
                    self.tell("speaking", sentence)
                    audio = await asyncio.to_thread(stretch, audio, self.settings["speed"])
                    busy = asyncio.ensure_future(asyncio.to_thread(self.speaker.play, np.concatenate([audio, GAP]), stopped))
                    await asyncio.shield(busy)
                    if stopped.is_set():
                        return
                self.text = ""
                self.tell(*(problem or ("done", "")))
            except asyncio.CancelledError:
                raise
            except v.VoiceError as error:
                self._fail(str(error), stopped)
            except Exception as error:
                v.log.exception("Reading failed")
                self._fail("No sound could be played. Check that your speakers or headphones are connected."
                           if type(error).__name__ == "PortAudioError" else "Something went wrong while reading that.", stopped)
            finally:
                stopped.set()
                for task in waiting.values():
                    task.cancel()
                await asyncio.gather(busy, *waiting.values(), return_exceptions=True)
                self.speaker.close()

    def _fail(self, message: str, stopped: threading.Event) -> None:
        if not stopped.is_set():
            self.text = ""
            self.tell("problem", message)
