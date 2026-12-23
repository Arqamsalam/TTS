import asyncio
import logging
import re
import shutil
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

import numpy as np
import soundfile
from fastapi import FastAPI, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import extract
from .voices import DATA, RATE, UnsupportedText, VoiceError, Voices, prune_cache

log = logging.getLogger("aloud")
STATIC = Path(__file__).parent.parent / "static"
EXPORTS = DATA / "exports"
MAX_UPLOAD = 60 * 1024 * 1024

voices = Voices()
exports: dict[str, dict] = {}


@asynccontextmanager
async def lifespan(_: FastAPI):
    shutil.rmtree(EXPORTS, ignore_errors=True)  # finished downloads from last time
    prune_cache()
    voices.kokoro.start()
    yield


app = FastAPI(title="Aloud", lifespan=lifespan)


@app.middleware("http")
async def headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; media-src 'self' blob:; img-src 'self' data:; "
        "frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    )
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers.setdefault("Cache-Control", "no-cache")
    return response


@app.exception_handler(extract.ExtractError)
@app.exception_handler(VoiceError)
async def plain_error(_: Request, error: Exception):
    status = 422 if isinstance(error, (extract.ExtractError, UnsupportedText)) else 503
    return JSONResponse({"detail": str(error)}, status)


class Link(BaseModel):
    url: str = Field(max_length=4000)


class Text(BaseModel):
    text: str = Field(max_length=3_000_000)


class Speech(BaseModel):
    text: str = Field(min_length=1, max_length=1000)
    voice: str


class Export(BaseModel):
    title: str = Field(max_length=500)
    voice: str
    blocks: list[list[str]] = Field(min_length=1, max_length=100_000)


@app.post("/api/extract/url")
async def extract_url(link: Link):
    return await extract.from_url(link.url.strip())


@app.post("/api/extract/text")
async def extract_text(body: Text):
    return await asyncio.to_thread(extract.from_text, body.text)


@app.post("/api/extract/file")
async def extract_file(file: UploadFile):
    data = await file.read(MAX_UPLOAD + 1)
    if len(data) > MAX_UPLOAD:
        raise extract.ExtractError("That file is over 60 MB, which is too large to open.")
    return await asyncio.to_thread(extract.from_file, file.filename or "file", data)


@app.get("/api/voices")
async def list_voices():
    return await voices.all()


@app.get("/api/status")
async def status():
    return {"kokoro": voices.kokoro.state, "progress": round(voices.kokoro.progress, 3)}


@app.post("/api/speak")
async def speak(body: Speech, request: Request):
    async def wanted() -> bool:
        return not await request.is_disconnected()

    try:
        path, used = await voices.speak(body.text, body.voice, wanted)
    except asyncio.CancelledError:
        return JSONResponse({"detail": "Cancelled"}, 499)
    return FileResponse(path, media_type="audio/flac", headers={"X-Voice-Used": used})


# --- MP3 downloads ---------------------------------------------------------------


@app.post("/api/export")
async def start_export(body: Export):
    if sum(job["state"] == "working" for job in exports.values()) >= 2:
        raise HTTPException(429, "Two downloads are already being made. Wait for one to finish.")
    key = uuid.uuid4().hex
    total = sum(map(len, body.blocks))
    exports[key] = job = {"state": "working", "done": 0, "total": total, "skipped": 0, "error": ""}
    job["task"] = asyncio.create_task(_export(key, job, body))
    return {"id": key}


async def _export(key: str, job: dict, body: Export) -> None:
    path = EXPORTS / f"{key}.mp3"
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with soundfile.SoundFile(path, "w", RATE, 1, format="MP3") as out:
            for block in body.blocks:
                for sentence in block:
                    try:
                        audio_path, _ = await voices.speak(sentence[:1000], body.voice)
                    except UnsupportedText:
                        job["skipped"] += 1
                    else:
                        audio, _ = await asyncio.to_thread(soundfile.read, audio_path, dtype="float32")
                        await asyncio.to_thread(out.write, audio)
                        out.write(np.zeros(int(RATE * 0.2), np.float32))
                    job["done"] += 1
                out.write(np.zeros(int(RATE * 0.4), np.float32))
        if job["skipped"] == job["total"]:
            raise VoiceError("This voice cannot read this text. Choose a voice in its language.")
        name = " ".join(re.sub(r'[\\/:*?"<>|\x00-\x1f]+', " ", body.title).split())
        job["name"] = f"{name[:100].strip(' .') or 'audio'}.mp3"
        job["state"] = "ready"
    except asyncio.CancelledError:
        job["state"] = "cancelled"
        path.unlink(missing_ok=True)
    except Exception as error:
        log.exception("Export failed")
        job["state"] = "failed"
        job["error"] = str(error) if isinstance(error, VoiceError) else "The MP3 could not be made."
        path.unlink(missing_ok=True)


def _job(key: str) -> dict:
    if key not in exports:
        raise HTTPException(404, "That download no longer exists.")
    return exports[key]


@app.get("/api/export/{key}")
async def export_status(key: str):
    return {name: value for name, value in _job(key).items() if name != "task"}


@app.delete("/api/export/{key}")
async def cancel_export(key: str):
    _job(key)["task"].cancel()
    return {"ok": True}


@app.get("/api/export/{key}/file")
async def export_file(key: str):
    job = _job(key)
    if job["state"] != "ready":
        raise HTTPException(409, "That download is not finished yet.")
    return FileResponse(EXPORTS / f"{key}.mp3", media_type="audio/mpeg", filename=job["name"])


app.mount("/", StaticFiles(directory=STATIC, html=True))
