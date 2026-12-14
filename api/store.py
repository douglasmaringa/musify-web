"""Jobs on disk, shared by the two processes.

The web process creates jobs and reads them; the worker process picks up queued
ones and writes their progress. Each job is a folder MUSIFY_DATA/jobs/<id> with
a job.json, replaced atomically on every write.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import time
from pathlib import Path

DATA = Path(os.environ.get("MUSIFY_DATA", "./data"))
JOBS = DATA / "jobs"
LIBRARY = DATA / "library"
LIBRARY_MAP = DATA / "library.json"
WORKER_STATE = DATA / "worker.json"
KEEP_DAYS = float(os.environ.get("MUSIFY_KEEP_DAYS", "14"))
MAX_STORE = float(os.environ.get("MUSIFY_MAX_STORE_GB", "6")) * 1024 ** 3
ID_RE = re.compile(r"^[0-9a-f]{32}$")
FINAL = ("done", "error")

JOBS.mkdir(parents=True, exist_ok=True)
LIBRARY.mkdir(parents=True, exist_ok=True)


def save(job: dict):
    d = JOBS / job["id"]
    tmp = d / f"job.json.{os.getpid()}.tmp"
    tmp.write_text(json.dumps(job), encoding="utf-8")
    tmp.replace(d / "job.json")


def load(job_id: str) -> dict | None:
    if not ID_RE.match(job_id or ""):
        return None
    try:
        return json.loads((JOBS / job_id / "job.json").read_text(encoding="utf-8"))
    except Exception:
        return None


def all_jobs() -> list[dict]:
    out = []
    for d in JOBS.iterdir():
        if d.is_dir() and ID_RE.match(d.name):
            job = load(d.name)
            if job:
                out.append(job)
    return out


def folder_bytes(d: Path) -> int:
    return sum(f.stat().st_size for f in d.rglob("*") if f.is_file())


def cleanup():
    """Removes finished uploads past their keep time, then the oldest while over the storage cap. Library songs stay."""
    finished = sorted((j for j in all_jobs() if j["status"] in FINAL and not j.get("library")), key=lambda j: j["created"])
    sizes = {j["id"]: folder_bytes(JOBS / j["id"]) for j in finished}
    total = sum(sizes.values())
    now = time.time()
    for j in finished:
        if now - j["created"] > KEEP_DAYS * 86400 or total > MAX_STORE:
            total -= sizes[j["id"]]
            shutil.rmtree(JOBS / j["id"], ignore_errors=True)
