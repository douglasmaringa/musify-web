"""Checks the running service end to end with the real models.

Builds a 32-second band mix with numpy (a piano part with known notes, plus
drums, bass and a lead voice), uploads it to this server's own API, waits, and
compares the notes that come back with the notes that were played.

It is a synthetic test: it proves every stage works and gives a rough accuracy
figure. It does not say how a commercial recording will fare.
"""
import io
import json
import os
import sys
import time
import urllib.request
import uuid
import wave

import numpy as np

SR = 44100
BASE = "http://127.0.0.1:8000" + os.environ.get("MUSIFY_BASE", "/musify") + "/api"
BPM = 100.0
BEAT = 60.0 / BPM
SECONDS = 32.0


def hz(m):
    return 440.0 * 2 ** ((m - 69) / 12)


def piano_note(m, dur, vel):
    n = int((dur + 0.6) * SR)
    t = np.arange(n) / SR
    f0 = hz(m)
    out = np.zeros(n)
    for k in range(1, 9):
        f = f0 * k * (1 + 0.0004 * k * k)  # slightly stretched partials, as on real strings
        if f > SR / 2.2:
            break
        out += (1.0 / k ** 1.3) * np.exp(-t * (1.6 + 0.9 * k)) * np.sin(2 * np.pi * f * t)
    env = np.minimum(1.0, t / 0.004)
    rel = np.clip((dur + 0.25 - t) / 0.25, 0, 1)
    return out * env * rel * vel


def build():
    n = int(SECONDS * SR)
    piano, drums, bass, lead = (np.zeros(n) for _ in range(4))
    rng = np.random.default_rng(7)
    prog = [(48, [60, 64, 67]), (45, [57, 60, 64]), (41, [53, 57, 60]), (43, [55, 59, 62])]  # C Am F G
    truth = []

    def add(buf, sig, at):
        i = int(at * SR)
        j = min(n, i + len(sig))
        if i < n:
            buf[i:j] += sig[: j - i]

    bars = int(SECONDS / (4 * BEAT))
    for bar in range(bars):
        root, chord = prog[bar % 4]
        t0 = bar * 4 * BEAT
        add(piano, piano_note(root, 2 * BEAT, 0.5), t0); truth.append((root, t0))
        add(piano, piano_note(root + 7, 2 * BEAT, 0.4), t0 + 2 * BEAT); truth.append((root + 7, t0 + 2 * BEAT))
        for i, step in enumerate([0, 1, 2, 1, 0, 2, 1, 2]):  # right hand eighth notes
            m = chord[step] + 12
            at = t0 + i * BEAT / 2
            add(piano, piano_note(m, BEAT / 2, 0.38), at); truth.append((m, at))
        for b in range(4):
            at = t0 + b * BEAT
            tt = np.arange(int(0.25 * SR)) / SR
            if b % 2 == 0:  # kick
                add(drums, 0.9 * np.sin(2 * np.pi * (50 + 70 * np.exp(-tt * 30)) * tt) * np.exp(-tt * 14), at)
            else:  # snare
                add(drums, 0.45 * rng.standard_normal(len(tt)) * np.exp(-tt * 22), at)
            hat = np.arange(int(0.05 * SR)) / SR
            add(drums, 0.12 * rng.standard_normal(len(hat)) * np.exp(-hat * 90), at + BEAT / 2)
            bt = np.arange(int(BEAT * 0.9 * SR)) / SR
            f = hz(root - 12)
            add(bass, 0.5 * (np.sin(2 * np.pi * f * bt) + 0.3 * np.sin(4 * np.pi * f * bt)) * np.minimum(1, bt / 0.01) * np.exp(-bt * 1.5), at)
        if bar >= 2:  # a sustained lead with vibrato, standing in for a singer
            lt = np.arange(int(4 * BEAT * SR)) / SR
            f = hz(chord[bar % 3] + 12) * (1 + 0.006 * np.sin(2 * np.pi * 5.5 * lt))
            ph = 2 * np.pi * np.cumsum(f) / SR
            sig = sum(np.sin(k * ph) / k for k in range(1, 6)) * 0.16 * np.minimum(1, lt / 0.08) * np.clip((4 * BEAT - lt) / 0.1, 0, 1)
            add(lead, sig, t0)
    mix = 0.55 * piano + 0.5 * drums + 0.5 * bass + 0.45 * lead
    mix = mix / (np.abs(mix).max() + 1e-9) * 0.9
    return mix, [(m, t) for m, t in truth if t < SECONDS - 0.5]


def wav_bytes(x):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR)
        pcm = (np.clip(x, -1, 1) * 32767).astype("<i2")
        w.writeframes(np.repeat(pcm[:, None], 2, axis=1).tobytes())
    return buf.getvalue()


def post(data, mode):
    boundary = uuid.uuid4().hex
    body = (f'--{boundary}\r\nContent-Disposition: form-data; name="mode"\r\n\r\n{mode}\r\n'
            f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="selftest.wav"\r\n'
            f'Content-Type: audio/wav\r\n\r\n').encode() + data + f"\r\n--{boundary}--\r\n".encode()
    req = urllib.request.Request(BASE + "/jobs", data=body, headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
    return json.loads(urllib.request.urlopen(req, timeout=120).read())["job_id"]


def get(path):
    return json.loads(urllib.request.urlopen(BASE + path, timeout=30).read())


def score(truth, notes, tol=0.1):
    used, hit = set(), 0
    for m, t in truth:
        for i, n in enumerate(notes):
            if i not in used and n["midi"] == m and abs(n["time"] - t) <= tol:
                used.add(i); hit += 1
                break
    recall = hit / max(1, len(truth))
    precision = hit / max(1, len(notes))
    return round(recall, 3), round(precision, 3)


def main():
    print("health:", get("/health"))
    mix, truth = build()
    job_id = post(wav_bytes(mix), "auto")
    t0, last = time.time(), None
    while True:
        j = get(f"/jobs/{job_id}")
        if j["status"] != last:
            print(f"{time.time() - t0:6.1f}s  {j['status']}", flush=True)
            last = j["status"]
        if j["status"] in ("done", "error"):
            break
        if time.time() - t0 > 1800:
            print("TIMED OUT"); sys.exit(1)
        time.sleep(2)
    if j["status"] == "error":
        print("FAILED:", j["error"]); sys.exit(1)
    notes = get(f"/jobs/{job_id}/notes")
    recall, precision = score(truth, notes)
    sizes = {}
    for name in ["original"] + j["stems"]:
        with urllib.request.urlopen(BASE + f"/jobs/{job_id}/audio/{name}.mp3", timeout=60) as r:
            sizes[name] = len(r.read())
    xml = urllib.request.urlopen(BASE + f"/jobs/{job_id}/musicxml", timeout=60).read()
    midi = urllib.request.urlopen(BASE + f"/jobs/{job_id}/midi", timeout=60).read()
    print(json.dumps({
        "seconds_of_audio": SECONDS, "seconds_taken": j["seconds_taken"],
        "piano_notes_played": len(truth), "notes_found": len(notes),
        "found_of_played": recall, "correct_of_found": precision,
        "piano_share_of_mix": j["piano_share"], "transcribed_from": j["transcribed_from"],
        "key": j["key"], "tempo": j["tempo"], "time_signature": j["time_signature"],
        "chords": [c["name"] for c in j["chords"][:8]],
        "stem_bytes": sizes, "musicxml_bytes": len(xml), "midi_bytes": len(midi), "warning": j["warning"],
    }, indent=1))
    ok = len(notes) > 0 and len(xml) > 1000 and all(v > 10000 for v in sizes.values())
    print("SELFTEST", "PASSED" if ok else "FAILED")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
