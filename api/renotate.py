"""Rewrites the sheet music of finished jobs from their saved notes, after the notation code has changed.
Seconds per song: the audio is only read again to find the beat. Usage: python renotate.py [library|all]"""
import json
import sys

import engrave
import notation
import pipeline
import store

only_library = (sys.argv[1] if len(sys.argv) > 1 else "library") != "all"
for job in store.all_jobs():
    d = store.JOBS / job["id"]
    if job["status"] != "done" or (only_library and not job.get("library")) or not (d / "notes.json").exists():
        continue
    import librosa

    notes = [{"onset_time": n["time"], "offset_time": n["time"] + n["duration"], "midi_note": n["midi"],
              "velocity": int(round(n["velocity"] * 127))} for n in json.loads((d / "notes.json").read_text())]
    wav = pipeline.decode(d / "original.mp3")
    a = notation.analyze(notes, librosa.resample(wav.mean(0), orig_sr=pipeline.SR, target_sr=22050), 22050, job["title"])
    pages = {}
    if a["musicxml"]:
        (d / "score.musicxml").write_text(a["musicxml"], encoding="utf-8")
        pages = engrave.engrave(a["musicxml"], d / "score")
    job.update(key=a["key"], tempo=a["tempo"], time_signature=a["time_signature"], chords=a["chords"],
               measures=a["measures"], has_score=bool(a["musicxml"]), score_pages=pages, rev=int(job.get("rev", 0)) + 1)
    store.save(job)
    print(job["title"], "->", a["key"], a["tempo"], a["time_signature"], "pages", pages, flush=True)
