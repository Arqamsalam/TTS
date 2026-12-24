"""The voices: Kokoro and the quick voices run on this machine, Edge voices come from Microsoft online."""
import asyncio
import hashlib
import io
import json
import logging
import os
import threading
import unicodedata
from pathlib import Path

import edge_tts
import httpx
import numpy as np
import soundfile

from . import text as t

log = logging.getLogger("aloud")

DATA = Path(os.environ.get("ALOUD_DATA", Path(__file__).parent.parent / "data"))
CACHE = DATA / "cache"
CACHE_LIMIT = 2 * 1024**3
RATE = 24000

KOKORO_REPO = (
    "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/"
    "1939ad2a8e416c0acfeecc08a694d14ef25f2231"
)
# The best graded voices from Kokoro's own list.
KOKORO_VOICES = {
    "af_heart": "Heart", "af_bella": "Bella", "af_nicole": "Nicole (whisper)",
    "am_michael": "Michael", "am_fenrir": "Fenrir", "am_puck": "Puck",
    "bf_emma": "Emma", "bm_george": "George", "bm_fable": "Fable",
}
FALLBACK = "kokoro:af_heart"
# Small voices made with Piper: plainer, but they start speaking at once even on a slow computer.
QUICK_VOICES = {"kristin": "Kristin", "john": "John"}
BUILT_IN: Path | None = None  # the folder of voices that came with the program, if any did


class VoiceError(Exception):
    """A voice could not do it, in words the reader can act on."""


class UnsupportedText(VoiceError):
    """This voice cannot read this script; another one can."""


# --- Kokoro -------------------------------------------------------------------


class KokoroEngine:
    def __init__(self) -> None:
        self.state = "waiting"  # waiting, downloading, ready, failed
        self.progress = 0.0
        self._model = None
        self._ready = asyncio.Event()
        self._lock = asyncio.Lock()  # one sentence at a time already uses every core

    def start(self) -> None:
        if self.state in ("waiting", "failed"):
            self.state = "downloading"
            self._ready.clear()
            self._task = asyncio.create_task(self._prepare())

    async def _prepare(self) -> None:
        try:
            if BUILT_IN:
                self._model = await asyncio.to_thread(self._load, BUILT_IN / "model.onnx", BUILT_IN / "voices.npz")
                self.state = "ready"
                return
            folder = DATA / "kokoro"
            folder.mkdir(parents=True, exist_ok=True)
            model, voices = folder / "model.onnx", folder / "voices.npz"
            async with httpx.AsyncClient(follow_redirects=True, timeout=60) as client:
                if not voices.exists():
                    styles = {}
                    for name in KOKORO_VOICES:
                        response = await client.get(f"{KOKORO_REPO}/voices/{name}.bin")
                        response.raise_for_status()
                        styles[name] = np.frombuffer(response.content, np.float32).reshape(-1, 1, 256)
                    partial = folder / "voices.part.npz"
                    np.savez(partial, **styles)
                    partial.replace(voices)
                if not model.exists():
                    await self._download(client, f"{KOKORO_REPO}/onnx/model.onnx", model)
            self._model = await asyncio.to_thread(self._load, model, voices)
            self.state = "ready"
        except Exception:
            log.exception("Kokoro could not be prepared")
            self.state = "failed"
        finally:
            self._ready.set()

    async def _download(self, client: httpx.AsyncClient, url: str, target: Path) -> None:
        partial = target.with_suffix(".part")
        async with client.stream("GET", url) as response:
            response.raise_for_status()
            total, done = int(response.headers.get("content-length", 0)), 0
            with partial.open("wb") as file:
                async for chunk in response.aiter_bytes(1 << 20):
                    file.write(chunk)
                    done += len(chunk)
                    self.progress = done / total if total else 0
        if total and done != total:
            raise OSError("The voice download was cut short")
        partial.replace(target)

    @staticmethod
    def _load(model: Path, voices: Path):
        from kokoro_onnx import Kokoro  # slow import, so only when needed

        return Kokoro(str(model), str(voices))

    async def speak(self, text: str, name: str, wanted=None) -> np.ndarray:
        if not t.mostly_latin(text):
            raise UnsupportedText("This voice only reads English. Choose a voice in this language.")
        self.start()
        await self._ready.wait()
        if self.state != "ready":
            raise VoiceError("This voice could not start. Choose Kristin or John in the settings." if BUILT_IN
                             else "The Kokoro voice could not be downloaded. Check your connection and try again.")
        async with self._lock:
            if wanted and not await wanted():
                raise asyncio.CancelledError  # the listener has moved on
            language = "en-gb" if name.startswith("b") else "en-us"
            try:
                audio, _ = await asyncio.to_thread(self._model.create, text, voice=name, lang=language)
            except ValueError as error:
                raise UnsupportedText("This voice could not pronounce that sentence.") from error
        return audio


# --- the quick voices -----------------------------------------------------------


class QuickEngine:
    def __init__(self) -> None:
        self._models: dict = {}
        self._lock = threading.Lock()

    def _load(self, name: str):
        if name not in self._models:
            import onnxruntime
            from kokoro_onnx.tokenizer import Tokenizer

            Tokenizer()  # tells the phonemizer where eSpeak is
            config = json.loads((BUILT_IN / f"{name}.json").read_text("utf-8"))
            session = onnxruntime.InferenceSession(str(BUILT_IN / f"{name}.onnx"), providers=["CPUExecutionProvider"])
            self._models[name] = session, config
        return self._models[name]

    def _say(self, text: str, name: str) -> np.ndarray:
        import phonemizer
        from kokoro_onnx.tokenizer import _espeak_lock  # shared, because eSpeak does one thing at a time

        with self._lock:
            session, config = self._load(name)
            accent = config["espeak"]["voice"]  # each voice only knows the sounds it was trained with
            accent = "en-gb" if accent == "en" else accent  # the same thing under another name
            with _espeak_lock:
                sounds = phonemizer.phonemize(text, accent, preserve_punctuation=True, with_stress=True).strip()
            known, ids = config["phoneme_id_map"], [1, 0]  # start; every sound is followed by a 0
            for sound in unicodedata.normalize("NFD", sounds):
                if sound in known and sound not in "()":
                    ids += [*known[sound], 0]
            if len(ids) == 2:
                raise UnsupportedText("This voice could not pronounce that sentence.")
            how = config["inference"]
            audio = session.run(None, {
                "input": np.array([[*ids, 2]], np.int64), "input_lengths": np.array([len(ids) + 1], np.int64),
                "scales": np.array([how["noise_scale"], how["length_scale"], how["noise_w"]], np.float32),
            })[0].squeeze()
        audio = audio * (0.5 / max(0.05, np.abs(audio).max()))  # as loud as the natural voices
        return resample(audio, config["audio"]["sample_rate"])

    async def speak(self, text: str, name: str) -> np.ndarray:
        if not t.mostly_latin(text):
            raise UnsupportedText("This voice only reads English. Choose a voice in this language.")
        return await asyncio.to_thread(self._say, text, name)


def resample(audio: np.ndarray, rate: int) -> np.ndarray:
    count = round(len(audio) * RATE / rate)
    return (np.fft.irfft(np.fft.rfft(audio), count) * (count / len(audio))).astype(np.float32)


# --- Edge ---------------------------------------------------------------------


def _proxy() -> str | None:
    return os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy")


async def edge_speak(text: str, name: str) -> np.ndarray:
    async def collect() -> bytes:
        mp3 = bytearray()
        async for part in edge_tts.Communicate(text, name, proxy=_proxy()).stream():
            if part["type"] == "audio":
                mp3 += part["data"]
        return bytes(mp3)

    try:
        audio, rate = soundfile.read(io.BytesIO(await asyncio.wait_for(collect(), 30)), dtype="float32")
    except Exception as error:  # an unofficial service can fail in any number of ways
        log.warning("Edge voice %s failed: %s", name, type(error).__name__)
        raise VoiceError("Microsoft's online voices are not answering right now.") from error
    if rate != RATE:
        raise VoiceError("Microsoft's online voices sent audio in an unexpected format.")
    return audio


async def _edge_voices() -> list[dict]:
    saved = DATA / "edge-voices.json"
    try:
        found = await edge_tts.list_voices(proxy=_proxy())
        voices = [
            {
                "id": f"edge:{v['ShortName']}",
                "name": v["ShortName"].split("-")[-1].removesuffix("Neural").replace("Multilingual", " (multilingual)"),
                "engine": "edge",
                "locale": v["Locale"],
                "gender": v["Gender"].lower(),
            }
            for v in found
        ]
        DATA.mkdir(parents=True, exist_ok=True)
        saved.write_text(json.dumps(voices))
        return voices
    except Exception as error:
        log.warning("Edge voice list unavailable: %s", type(error).__name__)
        return json.loads(saved.read_text()) if saved.exists() else []


# --- everything together --------------------------------------------------------


class Voices:
    def __init__(self) -> None:
        self.kokoro = KokoroEngine()
        self.quick = QuickEngine()
        self._list: list[dict] = []
        self._has_edge = False

    async def prepare(self, voice: str) -> None:
        """Get a voice ready before it is needed."""
        engine, _, name = voice.partition(":")
        if engine == "quick":
            try:
                await self.quick.speak("Ready.", name)
            except Exception:
                log.exception("A quick voice could not be prepared")
        else:
            self.kokoro.start()

    async def all(self) -> list[dict]:
        if not self._has_edge:
            edge = await _edge_voices()
            self._has_edge = bool(edge)
            self._list = [
                {
                    "id": f"kokoro:{key}", "name": name, "engine": "kokoro",
                    "locale": "en-GB" if key[0] == "b" else "en-US",
                    "gender": "female" if key[1] == "f" else "male",
                }
                for key, name in KOKORO_VOICES.items()
            ] + edge
        return self._list

    async def speak(self, text: str, voice: str, wanted=None) -> tuple[Path, str]:
        """Return an audio file and the voice that really spoke."""
        engine, _, name = voice.partition(":")
        if (engine == "kokoro" and name in KOKORO_VOICES) or (engine == "quick" and name in QUICK_VOICES and BUILT_IN):
            language = "en"  # no need to ask Microsoft for its list first
        else:
            voices = {v["id"]: v for v in await self.all()}
            if voice not in voices:
                raise VoiceError("That voice is not available. Choose another one.")
            language = voices[voice]["locale"].split("-")[0]
        spoken = t.for_speech(text, language)
        path = CACHE / f"{hashlib.sha256(f'{voice}|{spoken}'.encode()).hexdigest()}.flac"
        if path.exists():
            path.touch()
            return path, voice
        if not t.is_speakable(spoken):
            audio = np.zeros(RATE // 5, np.float32)
        elif engine == "kokoro":
            audio = await self.kokoro.speak(spoken, name, wanted)
        elif engine == "quick":
            audio = await self.quick.speak(spoken, name)
        else:
            try:
                audio = await edge_speak(spoken, name)
            except VoiceError:
                # Never the other way round: text given to a private voice stays here.
                if language != "en" or not t.mostly_latin(spoken):
                    raise
                return await self.speak(text, FALLBACK, wanted)
        await asyncio.to_thread(_save, path, trim(audio))
        return path, voice


def trim(audio: np.ndarray) -> np.ndarray:
    """Cut the silence voices leave at each end, so the gaps between sentences are ours."""
    loud = np.flatnonzero(np.abs(audio) > 0.004)
    if not len(loud):
        return audio
    return audio[max(0, loud[0] - RATE // 25): loud[-1] + RATE // 12]


def _save(path: Path, audio: np.ndarray) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    partial = path.with_suffix(f".{threading.get_ident()}.part")
    soundfile.write(partial, audio, RATE, format="FLAC")
    partial.replace(path)


def prune_cache() -> None:
    """Drop the least recently played audio once the cache outgrows its limit."""
    files = sorted(((f.stat().st_mtime, f.stat().st_size, f) for f in CACHE.glob("*.flac")), reverse=True)
    total = 0
    for _, size, file in files:
        total += size
        if total > CACHE_LIMIT:
            file.unlink(missing_ok=True)
