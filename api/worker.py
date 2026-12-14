"""The heavy half of Musify: takes queued jobs one at a time and runs them on every core.

It is a separate process from the web server on purpose. Song processing keeps the CPU (and Python) busy for
minutes; in its own process the pages, status checks and audio streams never wait behind it.
"""
from __future__ import annotations

import json
import os
import threading
import time
import traceback

import models
import pipeline
import store

try:
    os.nice(5)  # uses all the cores, but steps aside the moment the web servers on this machine need one
except Exception:
    pass


def heartbeat():
    while True:
        try:
            tmp = store.WORKER_STATE.with_suffix(".tmp")
            tmp.write_text(json.dumps({"models": models.state, "at": time.time(), "cores": os.cpu_count()}), encoding="utf-8")
            tmp.replace(store.WORKER_STATE)
        except Exception:
            pass
        time.sleep(3)


def recover():
    """Jobs that were mid-way when the worker last stopped: library songs go back in line, uploads are marked failed."""
    for job in store.all_jobs():
        if job["status"] in store.FINAL or job["status"] == "queued":
            continue
        if job.get("library") and (store.JOBS / job["id"] / job["input"]).exists():
            job.update(status="queued", progress=0.0)
        else:
            job.update(status="error", error="The server restarted while this was being processed. Please upload it again.")
        store.save(job)


def run(job):
    d = store.JOBS / job["id"]
    last = [0.0]

    def report(stage, progress):
        job["status"], job["progress"] = stage, round(float(progress), 3)
        if time.time() - last[0] > 1.0:
            last[0] = time.time()
            store.save(job)

    try:
        result = pipeline.run(d, d / job["input"], job["title"], job["mode"], report)
        job.update(result)
        job.update(status="done", progress=1.0)
    except pipeline.JobError as e:
        job.update(status="error", error=str(e))
    except Exception as e:
        print(f"job {job['id']} failed: {e!r}", flush=True)
        traceback.print_exc()
        job.update(status="error", error="Something went wrong while processing this file. Try again, or try a different file.")
    finally:
        try:  # the upload itself is no longer needed: original.mp3 is what the app plays
            (d / job["input"]).unlink(missing_ok=True)
        except Exception:
            pass
        # The library flag may have been changed by the web process meanwhile: keep its value.
        fresh = store.load(job["id"])
        if fresh is not None:
            job["library"] = fresh.get("library", job.get("library"))
        store.save(job)


def main():
    threading.Thread(target=heartbeat, daemon=True).start()
    recover()
    if os.environ.get("MUSIFY_PRELOAD", "1") == "1":
        threading.Thread(target=models.preload, daemon=True).start()
    last_cleanup = 0.0
    print(f"worker ready on {os.cpu_count()} cores", flush=True)
    while True:
        queued = sorted((j for j in store.all_jobs() if j["status"] == "queued"),
                        key=lambda j: (bool(j.get("library")), j["created"]))  # a visitor's upload goes before library songs
        if queued and not (store.JOBS / queued[0]["id"] / queued[0]["input"]).exists():
            queued[0].update(status="error", error="The uploaded file is missing. Please upload it again.")
            store.save(queued[0])
        elif queued:
            t0 = time.time()
            run(queued[0])
            print(f"job {queued[0]['id']} {queued[0]['status']} in {time.time() - t0:.0f}s", flush=True)
        else:
            time.sleep(1.0)
        if time.time() - last_cleanup > 600:
            last_cleanup = time.time()
            try:
                store.cleanup()
            except Exception:
                traceback.print_exc()


if __name__ == "__main__":
    main()
