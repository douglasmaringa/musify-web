"""Compares where the notes of one library song are best read from. For tuning; prints a table.
Usage: python diag.py <part of the file name> [start second] [end second]"""
import sys
from pathlib import Path

import numpy as np

import models
import pipeline
import store

name = sys.argv[1].lower()
t0 = float(sys.argv[2]) if len(sys.argv) > 2 else 0.0
t1 = float(sys.argv[3]) if len(sys.argv) > 3 else 1e9
path = next(f for f in sorted(store.LIBRARY.iterdir()) if name in f.name.lower())
wav = pipeline.decode(path)
a, b = int(t0 * pipeline.SR), min(wav.shape[1], int(t1 * pipeline.SR))
wav = wav[:, a:b]
secs = wav.shape[1] / pipeline.SR
print(path.name, f"{secs:.0f}s from {t0:.0f}s", flush=True)
stems = models.separate(wav)
total = float(np.mean(wav ** 2))
print("shares", {k: round(float(np.mean(v ** 2)) / total, 3) for k, v in stems.items()}, flush=True)
sources = {
    "original": wav,
    "minus vocals": wav - stems["vocals"],
    "piano stem": stems["piano"],
    "piano+other+guitar": stems["piano"] + stems["other"] + stems["guitar"],
}
t = models.get_transcriber()
step = 5.0
bins = int(np.ceil(secs / step))
print("window starts:", " ".join(f"{int(t0 + i * step):4d}" for i in range(bins)))
for thr in (0.3, 0.2):
    t.onset_threshold = thr
    for label, src in sources.items():
        notes, _ = models.transcribe(pipeline.to_mono16k(src))
        notes = [n for n in notes if n["offset_time"] - n["onset_time"] >= 0.045 and n["velocity"] >= 14]
        hist = np.zeros(bins, int)
        for n in notes:
            hist[min(bins - 1, int(n["onset_time"] / step))] += 1
        lo = sum(1 for n in notes if n["midi_note"] < 55)
        print(f"thr {thr} {label:20s} {len(notes):5d} (low {lo:4d}) |", " ".join(f"{h:4d}" for h in hist), flush=True)
t.onset_threshold = 0.3
