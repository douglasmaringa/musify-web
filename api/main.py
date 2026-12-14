"""Musify API: upload a song or video, get stems, notes, MIDI and sheet music.

Jobs run one at a time on a single worker thread and are kept on disk under
MUSIFY_DATA/jobs/<id>. The built web app is served from the same process.
"""
from __future__ import annotations

import json
import os
import queue
import re
import shutil
import threading
import time
import uuid
from pathlib import Path

from fastapi import APIRouter, FastAPI, File, Form, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

import models
import pipeline

BASE = "/" + os.environ.get("MUSIFY_BASE", "/musify").strip("/")
BASE = "" if BASE == "/" else BASE
DATA = Path(os.environ.get("MUSIFY_DATA", "./data"))
JOBS = DATA / "jobs"
# Songs every visitor can open without uploading: audio files dropped into this folder are processed once.
LIBRARY = DATA / "library"
LIBRARY_MAP = DATA / "library.json"
AUDIO_EXT = {".mp3", ".wav", ".m4a", ".flac", ".ogg", ".aac", ".mp4", ".mov", ".webm", ".mkv"}
WEB = Path(os.environ.get("MUSIFY_WEB", "./web"))
MAX_UPLOAD = int(os.environ.get("MUSIFY_MAX_UPLOAD_MB", "200")) * 1024 * 1024
KEEP_DAYS = float(os.environ.get("MUSIFY_KEEP_DAYS", "14"))
MAX_STORE = float(os.environ.get("MUSIFY_MAX_STORE_GB", "6")) * 1024 ** 3
MAX_QUEUE = 4
PER_IP_PER_HOUR = 8

ID_RE = re.compile(r"^[0-9a-f]{32}$")
STEM_NAMES = set(models.STEMS) | {"backing"}

JOBS.mkdir(parents=True, exist_ok=True)
LIBRARY.mkdir(parents=True, exist_ok=True)
try:
    os.nice(10)  # the other sites on this machine come first
except Exception:
    pass

jobs: dict[str, dict] = {}
work: "queue.Queue[str]" = queue.Queue()
lock = threading.Lock()
recent_by_ip: dict[str, list[float]] = {}


def save(job):
    tmp = JOBS / job["id"] / "job.json.tmp"
    tmp.write_text(json.dumps(job), encoding="utf-8")
    tmp.replace(JOBS / job["id"] / "job.json")


def load_all():
    for d in JOBS.iterdir():
        f = d / "job.json"
        if not (d.is_dir() and ID_RE.match(d.name) and f.exists()):
            continue
        try:
            job = json.loads(f.read_text(encoding="utf-8"))
        except Exception:
            continue
        if job.get("status") not in ("done", "error"):
            job.update(status="error", error="The server restarted while this was being processed. Please upload it again.")
            save(job)
        jobs[job["id"]] = job


def folder_bytes(d: Path) -> int:
    return sum(f.stat().st_size for f in d.rglob("*") if f.is_file())


def cleanup():
    """Removes jobs past their keep time, then the oldest ones while over the storage cap."""
    with lock:
        finished = sorted((j for j in jobs.values() if j["status"] in ("done", "error") and not j.get("library")),
                          key=lambda j: j["created"])
        sizes = {j["id"]: folder_bytes(JOBS / j["id"]) for j in finished if (JOBS / j["id"]).exists()}
        total = sum(sizes.values())
        now = time.time()
        for j in finished:
            old = now - j["created"] > KEEP_DAYS * 86400
            if old or total > MAX_STORE:
                total -= sizes.get(j["id"], 0)
                shutil.rmtree(JOBS / j["id"], ignore_errors=True)
                jobs.pop(j["id"], None)


def scan_library():
    """Queues every file in the library folder that has no finished job yet; forgets files that were removed."""
    with lock:
        try:
            known = json.loads(LIBRARY_MAP.read_text(encoding="utf-8"))
        except Exception:
            known = {}
        present = {f.name: f for f in sorted(LIBRARY.iterdir()) if f.is_file() and f.suffix.lower() in AUDIO_EXT}
        for name in list(known):
            if name not in present:
                job = jobs.get(known.pop(name))
                if job:
                    job["library"] = False
                    save(job)
        added = []
        for name, path in present.items():
            job = jobs.get(known.get(name, ""))
            if job and job["status"] != "error":
                continue
            job_id = uuid.uuid4().hex
            d = JOBS / job_id
            d.mkdir(parents=True)
            inp = "input" + path.suffix.lower()
            shutil.copyfile(path, d / inp)
            title = re.sub(r"[_]+", " ", path.stem).strip()[:120] or "Untitled"
            job = {"id": job_id, "status": "queued", "progress": 0.0, "error": None, "title": title,
                   "mode": "auto", "created": time.time(), "input": inp, "library": True}
            jobs[job_id] = job
            save(job)
            known[name] = job_id
            added.append(job_id)
        LIBRARY_MAP.write_text(json.dumps(known), encoding="utf-8")
    for job_id in added:
        work.put(job_id)
    return len(added)


def worker():
    while True:
        job_id = work.get()
        job = jobs.get(job_id)
        if not job:
            continue
        d = JOBS / job_id
        last = [0.0]

        def report(stage, progress):
            job["status"], job["progress"] = stage, round(float(progress), 3)
            if time.time() - last[0] > 2:
                last[0] = time.time()
                save(job)

        try:
            result = pipeline.run(d, d / job["input"], job["title"], job["mode"], report)
            job.update(result)
            job.update(status="done", progress=1.0)
        except pipeline.JobError as e:
            job.update(status="error", error=str(e))
        except Exception as e:
            import traceback

            print(f"job {job_id} failed: {e!r}", flush=True)
            traceback.print_exc()
            job.update(status="error", error="Something went wrong while processing this file. Try again, or try a different file.")
        finally:
            # The upload itself is no longer needed: original.mp3 is what the app plays.
            try:
                (d / job["input"]).unlink(missing_ok=True)
            except Exception:
                pass
            save(job)
            cleanup()


def public(job):
    waiting = 0
    if job["status"] == "queued":
        waiting = sum(1 for j in jobs.values() if j["status"] == "queued" and j["created"] < job["created"]) + 1
    keys = ("id", "status", "progress", "error", "title", "mode", "created", "duration", "note_count", "key",
            "tempo", "time_signature", "chords", "measures", "has_score", "stems", "piano_share",
            "transcribed_from", "warning", "seconds_taken", "library")
    out = {k: job.get(k) for k in keys}
    out["ahead"] = waiting
    return out


def err(msg, code=400):
    return JSONResponse({"error": msg}, status_code=code)


api = APIRouter(prefix=f"{BASE}/api")


@api.get("/health")
def health():
    return {"ok": True, "models": models.state,
            "queued": sum(1 for j in jobs.values() if j["status"] == "queued"),
            "running": sum(1 for j in jobs.values() if j["status"] not in ("queued", "done", "error"))}


@api.get("/library")
def library():
    items = [public(j) for j in jobs.values() if j.get("library")]
    return sorted(items, key=lambda j: j["title"].lower())


@api.post("/library/rescan")
def library_rescan(request: Request):
    # Only from the server itself (deploy/ops.sh): never through the web server.
    host = request.client.host if request.client else ""
    if host not in ("127.0.0.1", "::1") or request.headers.get("x-forwarded-for"):
        return err("Not available.", 404)
    return {"queued": scan_library()}


@api.post("/jobs")
async def create_job(request: Request, file: UploadFile = File(...), mode: str = Form("auto")):
    ip = (request.headers.get("x-forwarded-for") or (request.client.host if request.client else "?")).split(",")[0].strip()
    now = time.time()
    hits = [t for t in recent_by_ip.get(ip, []) if now - t < 3600]
    if len(hits) >= PER_IP_PER_HOUR:
        return err("Too many uploads in the last hour. Please try again later.", 429)
    if sum(1 for j in jobs.values() if j["status"] == "queued") >= MAX_QUEUE:
        return err("The queue is full right now. Please try again in a few minutes.", 429)

    job_id = uuid.uuid4().hex
    d = JOBS / job_id
    d.mkdir(parents=True)
    ext = re.sub(r"[^a-z0-9.]", "", os.path.splitext(file.filename or "")[1].lower())[:8]
    name = "input" + (ext if ext.startswith(".") else "")
    size = 0
    try:
        with open(d / name, "wb") as f:
            while chunk := await file.read(1 << 20):
                size += len(chunk)
                if size > MAX_UPLOAD:
                    raise ValueError("big")
                f.write(chunk)
    except ValueError:
        shutil.rmtree(d, ignore_errors=True)
        return err(f"File too large. The limit is {MAX_UPLOAD // (1024 * 1024)} MB.", 413)
    if size == 0:
        shutil.rmtree(d, ignore_errors=True)
        return err("That file is empty.")

    title = re.sub(r"\.[^.]+$", "", os.path.basename(file.filename or "")).replace("_", " ").strip()[:120] or "Untitled"
    job = {"id": job_id, "status": "queued", "progress": 0.0, "error": None, "title": title,
           "mode": "solo" if mode == "solo" else "auto", "created": now, "input": name}
    jobs[job_id] = job
    save(job)
    recent_by_ip[ip] = hits + [now]
    work.put(job_id)
    return {"job_id": job_id}


def find(job_id):
    return jobs.get(job_id) if ID_RE.match(job_id or "") else None


@api.get("/jobs/{job_id}")
def get_job(job_id: str):
    job = find(job_id)
    return public(job) if job else err("This project is no longer on the server.", 404)


def send(job_id, rel, media, filename=None):
    job = find(job_id)
    path = JOBS / job_id / rel if job else None
    if not path or not path.is_file():
        return err("Not available.", 404)
    headers = {"Cache-Control": "private, max-age=86400"}
    if filename:
        safe = re.sub(r'[^A-Za-z0-9 ._()-]', "", f"{job['title']} - {filename}")
        return FileResponse(path, media_type=media, filename=safe, headers=headers)
    return FileResponse(path, media_type=media, headers=headers)


@api.get("/jobs/{job_id}/notes")
def get_notes(job_id: str):
    return send(job_id, "notes.json", "application/json")


@api.get("/jobs/{job_id}/midi")
def get_midi(job_id: str):
    return send(job_id, "piano.mid", "audio/midi", "piano.mid")


@api.get("/jobs/{job_id}/musicxml")
def get_xml(job_id: str, download: int = 0):
    return send(job_id, "score.musicxml", "application/vnd.recordare.musicxml+xml", "score.musicxml" if download else None)


@api.get("/jobs/{job_id}/audio/{name}")
def get_audio(job_id: str, name: str, download: int = 0):
    stem = name.removesuffix(".mp3")
    if stem == "original":
        return send(job_id, "original.mp3", "audio/mpeg", "original.mp3" if download else None)
    if stem not in STEM_NAMES:
        return err("Not available.", 404)
    return send(job_id, f"stems/{stem}.mp3", "audio/mpeg", f"{stem}.mp3" if download else None)


app = FastAPI(title="Musify", docs_url=None, redoc_url=None, openapi_url=None)
app.include_router(api)

if os.environ.get("MUSIFY_DEV_CORS") == "1":
    from fastapi.middleware.cors import CORSMiddleware

    app.add_middleware(CORSMiddleware, allow_origin_regex=r"http://localhost:\d+", allow_methods=["*"], allow_headers=["*"])


@app.on_event("startup")
def start():
    load_all()
    cleanup()
    scan_library()
    threading.Thread(target=worker, daemon=True).start()
    if os.environ.get("MUSIFY_PRELOAD", "1") == "1":
        threading.Thread(target=models.preload, daemon=True).start()


if WEB.is_dir():
    app.mount(BASE or "/", StaticFiles(directory=WEB, html=True), name="web")
