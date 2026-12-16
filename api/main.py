"""Musify web process: the API and the built web app.

It only creates jobs and hands out results. The processing itself happens in the worker process (worker.py),
so nothing here ever waits behind a song being processed.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import threading
import time
import uuid
from pathlib import Path

from fastapi import APIRouter, FastAPI, File, Form, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

import shop
import store
from store import JOBS, LIBRARY, LIBRARY_MAP

BASE = "/" + os.environ.get("MUSIFY_BASE", "").strip("/")
BASE = "" if BASE == "/" else BASE
WEB = Path(os.environ.get("MUSIFY_WEB", "./web"))
MAX_UPLOAD = int(os.environ.get("MUSIFY_MAX_UPLOAD_MB", "200")) * 1024 * 1024
MAX_QUEUE = 4
PER_IP_PER_HOUR = 8
STEMS = ["piano", "vocals", "drums", "bass", "guitar", "other"]
STEM_NAMES = set(STEMS) | {"backing"}
AUDIO_EXT = {".mp3", ".wav", ".m4a", ".flac", ".ogg", ".aac", ".mp4", ".mov", ".webm", ".mkv"}

lock = threading.Lock()
recent_by_ip: dict[str, list[float]] = {}
_list_cache = {"at": 0.0, "jobs": []}


def jobs_now() -> list[dict]:
    """Every job, re-read from disk at most once a second."""
    if time.time() - _list_cache["at"] > 1.0:
        _list_cache.update(jobs=store.all_jobs(), at=time.time())
    return _list_cache["jobs"]


def scan_library(redo: bool = False, only: str = "") -> int:
    """Queues every file in the library folder that has no finished job yet; forgets files that were removed.
    With `redo`, every song is processed again and its earlier result is let go."""
    with lock:
        try:
            known = json.loads(LIBRARY_MAP.read_text(encoding="utf-8"))
        except Exception:
            known = {}
        present = {f.name: f for f in sorted(LIBRARY.iterdir()) if f.is_file() and f.suffix.lower() in AUDIO_EXT}
        for name in list(known):
            if name not in present:
                job = store.load(known.pop(name))
                if job:
                    job["library"] = False
                    store.save(job)
        added = 0
        for name, path in present.items():
            job = store.load(known.get(name, ""))
            if job and job["status"] != "error" and not (redo and only.lower() in name.lower()):
                continue
            if job:
                job["library"] = False
                if job["status"] not in store.FINAL:
                    job.update(status="error", error="Replaced by a newer run.")
                store.save(job)
            job_id = uuid.uuid4().hex
            d = JOBS / job_id
            d.mkdir(parents=True)
            inp = "input" + path.suffix.lower()
            shutil.copyfile(path, d / inp)
            title = re.sub(r"[_]+", " ", path.stem).strip()[:120] or "Untitled"
            store.save({"id": job_id, "status": "queued", "progress": 0.0, "error": None, "title": title,
                        "mode": "auto", "created": time.time(), "input": inp, "library": True})
            known[name] = job_id
            added += 1
        LIBRARY_MAP.write_text(json.dumps(known), encoding="utf-8")
        _list_cache["at"] = 0.0
    return added


PUBLIC_KEYS = ("id", "status", "progress", "error", "title", "mode", "created", "duration", "note_count", "key",
               "tempo", "time_signature", "chords", "measures", "beats", "has_score", "score_pages", "easy_pages", "easy_count",
               "stems", "has_video", "piano_share",
               "transcribed_from", "kind", "notes_rescued", "warning", "seconds_taken", "library", "rev", "starter", "level", "premium")


def public(job, with_detail=True):
    out = {k: job.get(k) for k in PUBLIC_KEYS if with_detail or k not in ("chords", "measures", "beats")}
    out["ahead"] = 0
    if job["status"] == "queued":
        out["ahead"] = sum(1 for j in jobs_now() if j["status"] not in store.FINAL and j["created"] < job["created"]) + 1
    return out


def err(msg, code=400):
    return JSONResponse({"error": msg}, status_code=code)


api = APIRouter(prefix=f"{BASE}/api")


@api.get("/health")
def health():
    try:
        w = json.loads(store.WORKER_STATE.read_text(encoding="utf-8"))
        worker = {"alive": time.time() - w.get("at", 0) < 20, "models": w.get("models"), "cores": w.get("cores")}
    except Exception:
        worker = {"alive": False, "models": None}
    js = jobs_now()
    return {"ok": True, "worker": worker, "payments": shop.payments(), "pack_cents": shop.PACK_CENTS,
            "queued": sum(1 for j in js if j["status"] == "queued"),
            "running": sum(1 for j in js if j["status"] not in ("queued",) + store.FINAL)}


@api.get("/library")
def library():
    items = [public(j, with_detail=j["status"] == "done") for j in jobs_now() if j.get("library")]
    return sorted(items, key=lambda j: (j.get("starter") or 99, j["title"].lower()))


@api.post("/library/rescan")
def library_rescan(request: Request, redo: int = 0, only: str = ""):
    # Only from the server itself (deploy/ops.sh): never through the web server.
    host = request.client.host if request.client else ""
    if host not in ("127.0.0.1", "::1") or request.headers.get("x-forwarded-for"):
        return err("Not available.", 404)
    return {"queued": scan_library(bool(redo), only[:40])}


@api.post("/jobs")
async def create_job(request: Request, file: UploadFile = File(...), mode: str = Form("auto"), who: str = Form("")):
    if not shop.WHO_RE.match(who):
        return err("Please reload the page and try again.")
    if shop.balance(who)["left"] <= 0:
        return err("You have used your free song. Get a song pack to add more.", 402)
    ip = (request.headers.get("x-forwarded-for") or (request.client.host if request.client else "?")).split(",")[0].strip()
    now = time.time()
    hits = [t for t in recent_by_ip.get(ip, []) if now - t < 3600]
    if len(hits) >= PER_IP_PER_HOUR:
        return err("Too many uploads in the last hour. Please try again later.", 429)
    if sum(1 for j in jobs_now() if j["status"] == "queued" and not j.get("library")) >= MAX_QUEUE:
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
    if not shop.spend(who):
        shutil.rmtree(d, ignore_errors=True)
        return err("You have used your free song. Get a song pack to add more.", 402)

    title = re.sub(r"\.[^.]+$", "", os.path.basename(file.filename or "")).replace("_", " ").strip()[:120] or "Untitled"
    store.save({"id": job_id, "status": "queued", "progress": 0.0, "error": None, "title": title,
                "mode": "solo" if mode == "solo" else "auto", "created": now, "input": name, "who": who})
    shop.log(shop.EVENTS, {"who": who, "e": "upload"})
    recent_by_ip[ip] = hits + [now]
    _list_cache["at"] = 0.0
    return {"job_id": job_id}


@api.get("/jobs/{job_id}")
def get_job(job_id: str):
    job = store.load(job_id)
    if not job:
        return err("This project is no longer on the server.", 404)
    if job["status"] == "error" and job.get("who") and not job.get("refunded"):
        # a song that could not be processed does not cost anything
        job["refunded"] = True
        store.save(job)
        shop.refund(job["who"])
    return JSONResponse(public(job), headers={"Cache-Control": "no-store"})


def origin_of(request: Request) -> str:
    fixed = os.environ.get("PUBLIC_URL", "").strip()
    if fixed:
        return fixed
    proto = request.headers.get("x-forwarded-proto") or request.url.scheme
    return f"{proto}://{request.headers.get('host')}{BASE}"


def client_ip(request: Request) -> str:
    return (request.headers.get("x-forwarded-for") or (request.client.host if request.client else "?")).split(",")[0].strip()


_rate: dict[str, list[float]] = {}


def limited(request: Request, what: str, per_hour: int) -> bool:
    key, now = f"{what}:{client_ip(request)}", time.time()
    hits = [t for t in _rate.get(key, []) if now - t < 3600]
    _rate[key] = hits + [now]
    return len(hits) >= per_hour


@api.get("/me")
def me(who: str = ""):
    if not shop.WHO_RE.match(who):
        return err("Not available.", 404)
    return JSONResponse(shop.balance(who), headers={"Cache-Control": "no-store"})


@api.post("/event")
async def event(request: Request):
    try:
        b = await request.json()
    except Exception:
        return err("Bad request.")
    name, who = str(b.get("e", ""))[:30], str(b.get("who", ""))
    if not re.match(r"^[a-z_]{2,30}$", name) or not shop.WHO_RE.match(who) or limited(request, "event", 900):
        return {"ok": False}
    # Only people count: not link-preview robots, not our own test links, and only once the page has seen a touch,
    # a scroll or five seconds of being looked at.
    ua = request.headers.get("user-agent", "")
    robot = not ua or re.search(r"bot|crawl|spider|preview|facebookexternalhit|facebot|headless|lighthouse|curl|python|whatsapp|slack", ua, re.I)
    ours = re.match(r"(setup-check|final-check|ad-)", str(b.get("src", "")))
    if robot or ours or b.get("human") is not True:
        return {"ok": True}
    row = {"who": who, "e": name}
    row["path"] = re.sub(r"[^A-Za-z0-9_./-]", "", str(b.get("path", "")))[:60]
    row["tz"] = re.sub(r"[^A-Za-z0-9_/+-]", "", str(b.get("tz", "")))[:40]
    row["dev"] = b.get("dev") if b.get("dev") in ("phone", "tablet", "computer") else ""
    if b.get("detail"):
        row["detail"] = re.sub(r"[^A-Za-z0-9_ .:,()-]", "", str(b["detail"]))[:100]
    if b.get("src"):
        row["src"] = re.sub(r"[^A-Za-z0-9_.-]", "", str(b["src"]))[:60]
    shop.log(shop.EVENTS, row)
    return {"ok": True}


@api.post("/report")
async def report(request: Request):
    """A visitor's own words about something that went wrong. Kept short, never shown publicly."""
    try:
        b = await request.json()
    except Exception:
        return err("Bad request.")
    text = re.sub(r"[\x00-\x1f<>]", " ", str(b.get("text", ""))).strip()[:600]
    if len(text) >= 3 and not limited(request, "report", 6):
        shop.log(shop.REPORTS, {"text": text, "path": re.sub(r"[^A-Za-z0-9_./-]", "", str(b.get("path", "")))[:60],
                                "dev": b.get("dev") if b.get("dev") in ("phone", "tablet", "computer") else "",
                                "ua": request.headers.get("user-agent", "")[:120]})
    return {"ok": True}


@api.post("/checkout")
async def checkout(request: Request):
    b = await request.json()
    who = str(b.get("who", ""))
    if not shop.WHO_RE.match(who) or limited(request, "checkout", 20):
        return err("Please try again later.", 429)
    if shop.payments() == "off":
        return err("Payments are not set up yet.", 503)
    try:
        url = shop.checkout(who, origin_of(request), str(b.get("src", "")))
    except Exception as e:
        print(f"checkout failed: {e!r}", flush=True)
        return err("The payment page could not be opened. Please try again.", 502)
    shop.log(shop.EVENTS, {"who": who, "e": "checkout_start"})
    return {"url": url}


@api.get("/confirm")
def confirm(request: Request, session_id: str = "", who: str = ""):
    if limited(request, "confirm", 60) or not shop.WHO_RE.match(who):
        return err("Please try again later.", 429)
    try:
        r = shop.confirm(session_id, who)
    except Exception as e:
        print(f"confirm failed: {e!r}", flush=True)
        return err("Could not check the payment. Please reload in a moment.", 502)
    return {**r, **shop.balance(who)}


@api.post("/restore")
async def restore(request: Request):
    b = await request.json()
    who, email = str(b.get("who", "")), str(b.get("email", ""))[:200]
    if not shop.WHO_RE.match(who) or "@" not in email or limited(request, "restore", 10):
        return err("Please try again later.", 429)
    return {"ok": shop.restore(email, who), **shop.balance(who)}


@api.get("/stats")
def stats(key: str = ""):
    import hmac

    if not hmac.compare_digest(key, shop.STATS_KEY.read_text(encoding="utf-8").strip()):
        return err("Not available.", 404)
    return shop.stats()


def send(job_id, rel, media, filename=None):
    job = store.load(job_id)
    path = JOBS / job_id / rel if job else None
    if not path or not path.is_file():
        return err("Not available.", 404)
    # Results can be rewritten (deploy/ops.sh renotate): browsers re-check, cheaply, instead of trusting an old copy.
    headers = {"Cache-Control": "private, no-cache"}
    if filename:
        safe = re.sub(r"[^A-Za-z0-9 ._()-]", "", f"{job['title']} - {filename}")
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


@api.get("/jobs/{job_id}/video")
def get_video(job_id: str):
    return send(job_id, "video.mp4", "video/mp4")


@api.get("/jobs/{job_id}/score/{layout}/{page}")
def get_score_page(job_id: str, layout: str, page: str):
    n = page.removesuffix(".svg")
    kind, _, width = layout.partition("-")   # "wide", "narrow", "easy-wide", "easy-narrow"
    if not width:
        kind, width = "full", kind
    if kind not in ("full", "easy") or width not in ("wide", "narrow") or not n.isdigit():
        return err("Not available.", 404)
    folder = "score" if kind == "full" else "score_easy"
    return send(job_id, f"{folder}/{width}/{int(n)}.svg", "image/svg+xml")


@api.get("/jobs/{job_id}/audio/{name}")
def get_audio(job_id: str, name: str, download: int = 0):
    stem = name.removesuffix(".mp3")
    if stem == "original":
        return send(job_id, "original.mp3", "audio/mpeg", "original.mp3" if download else None)
    if stem not in STEM_NAMES:
        return err("Not available.", 404)
    return send(job_id, f"stems/{stem}.mp3", "audio/mpeg", f"{stem}.mp3" if download else None)


app = FastAPI(title="Piano lessons", docs_url=None, redoc_url=None, openapi_url=None)
app.include_router(api)

if os.environ.get("MUSIFY_DEV_CORS") == "1":
    from fastapi.middleware.cors import CORSMiddleware

    app.add_middleware(CORSMiddleware, allow_origin_regex=r"http://localhost:\d+", allow_methods=["*"], allow_headers=["*"])


@app.on_event("startup")
def start():
    scan_library()

    def starters():
        try:
            import starter

            starter.build()
            _list_cache["at"] = 0.0
        except Exception as e:
            print(f"starter lessons failed: {e!r}", flush=True)

    threading.Thread(target=starters, daemon=True).start()
    if os.environ.get("MUSIFY_INLINE_WORKER") == "1":  # local development: one process does both
        import worker

        threading.Thread(target=worker.main, daemon=True).start()


class WebFiles(StaticFiles):
    """The built app. Its hashed files never change, so browsers may keep them; the page itself is always re-checked."""

    async def get_response(self, path, scope):
        resp = await super().get_response(path, scope)
        if path.startswith("_next/static/") or path.startswith("salamander/"):
            resp.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        elif path in (".", "index.html", ""):
            resp.headers["Cache-Control"] = "no-cache"
        return resp


if WEB.is_dir():
    app.mount(BASE or "/", WebFiles(directory=WEB, html=True), name="web")
