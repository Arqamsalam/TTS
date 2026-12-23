import io
import time

import numpy as np
import pytest
import soundfile
from fastapi.testclient import TestClient

from app import main, voices

LIST = [
    {"id": "edge:en-US-AvaNeural", "name": "Ava", "engine": "edge", "locale": "en-US", "gender": "female"},
    {"id": "edge:ar-EG-SalmaNeural", "name": "Salma", "engine": "edge", "locale": "ar-EG", "gender": "female"},
]


@pytest.fixture
def client(monkeypatch):
    """The real app with voices that hum instead of speaking."""
    state = {"edge_down": False, "spoken": []}
    hum = np.sin(np.arange(24000) / 10).astype(np.float32) / 2

    async def edge_list():
        return LIST

    async def edge(text, name):
        if state["edge_down"]:
            raise voices.VoiceError("Microsoft's online voices are not answering right now.")
        state["spoken"].append(name)
        return hum

    class Model:
        def create(self, text, voice, lang):
            state["spoken"].append(voice)
            return hum, 24000

    async def prepare(self):
        self._model, self.state = Model(), "ready"
        self._ready.set()

    monkeypatch.setattr(voices, "_edge_voices", edge_list)
    monkeypatch.setattr(voices, "edge_speak", edge)
    monkeypatch.setattr(voices.KokoroEngine, "_prepare", prepare)
    monkeypatch.setattr(main, "voices", voices.Voices())
    with TestClient(main.app) as c:
        c.state = state
        yield c


def say(client, text, voice):
    return client.post("/api/speak", json={"text": text, "voice": voice})


def test_speak_and_cache(client):
    first = say(client, "Hello there cache.", "kokoro:af_heart")
    assert first.status_code == 200
    audio, rate = soundfile.read(io.BytesIO(first.content))
    assert rate == 24000 and len(audio) > 20000
    say(client, "Hello there cache.", "kokoro:af_heart")
    assert client.state["spoken"] == ["af_heart"]


def test_english_edge_voice_falls_back(client):
    client.state["edge_down"] = True
    assert say(client, "Fall back please.", "edge:en-US-AvaNeural").headers["x-voice-used"] == "kokoro:af_heart"
    assert say(client, "مرحبا بكم", "edge:ar-EG-SalmaNeural").status_code == 503
    assert say(client, "مرحبا", "edge:en-US-AvaNeural").status_code == 503


def test_private_voice_never_goes_online(client):
    assert say(client, "مرحبا", "kokoro:af_heart").status_code == 422
    assert client.state["spoken"] == []


def finished(client, blocks, voice="kokoro:af_heart"):
    key = client.post("/api/export", json={"title": 'A/B: "x"', "voice": voice, "blocks": blocks}).json()["id"]
    for _ in range(100):
        job = client.get(f"/api/export/{key}").json()
        if job["state"] != "working":
            return key, job
        time.sleep(0.05)
    raise AssertionError("export never finished")


def test_export(client):
    key, job = finished(client, [["One.", "Two."], ["Three.", "مرحبا بكم"]])
    assert (job["state"], job["done"], job["skipped"], job["name"]) == ("ready", 4, 1, "A B x.mp3")
    audio, _ = soundfile.read(io.BytesIO(client.get(f"/api/export/{key}/file").content))
    assert len(audio) == pytest.approx(4.4 * 24000, rel=0.02)  # three hums, plus the pauses


def test_export_that_reads_nothing_fails(client):
    _, job = finished(client, [["مرحبا بكم"]])
    assert job["state"] == "failed" and "language" in job["error"]


def test_bad_requests(client):
    assert say(client, "Hi", "kokoro:nobody").status_code == 503
    assert client.get("/api/export/none").status_code == 404
    assert client.post("/api/extract/text", json={"text": "..."}).status_code == 422
