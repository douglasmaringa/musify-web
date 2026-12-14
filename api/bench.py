"""Times the two models on this machine with different ways of sharing the cores, to pick the fastest settings.
Usage: python bench.py [seconds of audio, default 60]"""
import os
import sys
import time

import numpy as np

import models

secs = float(sys.argv[1]) if len(sys.argv) > 1 else 60.0
rng = np.random.default_rng(1)
t = np.arange(int(secs * 44100)) / 44100
wav = (0.2 * np.sin(2 * np.pi * 220 * t) + 0.1 * np.sin(2 * np.pi * 523 * t) + 0.05 * rng.standard_normal(len(t))).astype(np.float32)
wav = np.stack([wav, wav])
a16 = wav[0][::3][: int(secs * 16000)].copy()  # speed only: the content does not matter
print(f"cores {os.cpu_count()}, {secs:.0f}s of audio", flush=True)
models.get_separator(); models.get_transcriber()
for w in (0, 2, 4):
    t0 = time.time(); models.separate(wav, workers=w)
    print(f"separate  workers={w}: {time.time() - t0:6.1f}s", flush=True)
for w, b in ((1, 1), (1, 4), (2, 2), (4, 1), (4, 2), (8, 1)):
    t0 = time.time(); models.transcribe(a16, workers=w, batch_size=b)
    print(f"transcribe workers={w} batch={b}: {time.time() - t0:6.1f}s", flush=True)
