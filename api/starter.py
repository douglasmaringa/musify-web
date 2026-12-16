"""The ready-made lessons every visitor gets: short arrangements of tunes that belong to everyone, written out here
note by note, so nothing in them is a recording that belongs to someone else. Built once per version into ordinary
finished jobs, so the app shows them exactly as it shows an uploaded song."""
from __future__ import annotations

import hashlib
import time

import numpy as np

import store

VERSION = 4
NOTE = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}


def midi(name: str) -> int:
    n = NOTE[name[0]] + (1 if "#" in name else 0) - (1 if "b" in name[1:] else 0)
    return n + 12 * (int(name[-1]) + 1)


def line(text: str, bpm: float, start: float = 0.0, vel: int = 80):
    """'C4 D4:2 C3+G3:4 r:1' -> note events. A length is in beats; without one a token is one beat."""
    out, t, beat = [], start, 60.0 / bpm
    for tok in text.split():
        if tok == "|":
            continue
        name, _, length = tok.partition(":")
        d = float(length or 1) * beat
        if name != "r":
            for k in name.split("+"):
                out.append({"midi_note": midi(k), "onset_time": round(t, 4), "offset_time": round(t + d * 0.92, 4), "velocity": vel})
        t += d
    return out


TWINKLE_R = ("C4 C4 G4 G4 | A4 A4 G4:2 | F4 F4 E4 E4 | D4 D4 C4:2 | G4 G4 F4 F4 | E4 E4 D4:2 | G4 G4 F4 F4 | E4 E4 D4:2 | "
             "C4 C4 G4 G4 | A4 A4 G4:2 | F4 F4 E4 E4 | D4 D4 C4:2")
TWINKLE_L = ("C3+G3:2 C3+G3:2 | F3+A3:2 C3+G3:2 | F3+A3:2 C3+G3:2 | G3+B3:2 C3+G3:2 | C3+G3:2 F3+A3:2 | C3+G3:2 G3+B3:2 | "
             "C3+G3:2 F3+A3:2 | C3+G3:2 G3+B3:2 | C3+G3:2 C3+G3:2 | F3+A3:2 C3+G3:2 | F3+A3:2 C3+G3:2 | G3+B3:2 C3+G3:2")
ODE_A = "E5 E5 F5 G5 | G5 F5 E5 D5 | C5 C5 D5 E5 | "
ODE_R = (ODE_A + "E5:1.5 D5:.5 D5:2 | " + ODE_A + "D5:1.5 C5:.5 C5:2 | D5 D5 E5 C5 | D5 E5:.5 F5:.5 E5 C5 | "
         "D5 E5:.5 F5:.5 E5 D5 | C5 D5 G4:2 | " + ODE_A + "D5:1.5 C5:.5 C5:2")
ODE_LA = "C3+G3:4 | C3+G3:2 G2+D3:2 | C3+G3:4 | "
ODE_L = (ODE_LA + "G2+D3:4 | " + ODE_LA + "G2+D3:2 C3+G3:2 | G2+D3:4 | G2+D3:2 C3+G3:2 | G2+D3:4 | C3+G3:2 G2+D3:2 | "
         + ODE_LA + "G2+D3:2 C3+G3:2")
ELISE_A = "E5:.5 D#5:.5 | E5:.5 D#5:.5 E5:.5 B4:.5 D5:.5 C5:.5 | A4:1 r:.5 C4:.5 E4:.5 A4:.5 | B4:1 r:.5 E4:.5 G#4:.5 B4:.5 | "
ELISE_R = (ELISE_A + "C5:1 r:.5 E4:.5 " + ELISE_A.replace("G#4:.5 B4:.5 | ", "C5:.5 B4:.5 | ") + "A4:2")
ELISE_LA = "r:1 | r:3 | A2:.5 E3:.5 A3:.5 r:1.5 | E2:.5 E3:.5 G#3:.5 r:1.5 | "
ELISE_L = ELISE_LA + "A2:.5 E3:.5 A3:.5 r:.5 " + ELISE_LA + "A2:.5 E3:.5 A3:1"

# Pachelbel's Canon in D, arranged here for two hands: the ground bass, then the two slow lines, then the running one.
CANON_BASS = "D3+A3:2 A2+E3:2 | B2+F#3:2 F#2+C#3:2 | G2+D3:2 D3+A3:2 | G2+D3:2 A2+E3:2 | "
CANON_ARP = ("D3:.5 F#3:.5 A3:.5 F#3:.5 A2:.5 C#3:.5 E3:.5 C#3:.5 | B2:.5 D3:.5 F#3:.5 D3:.5 F#2:.5 A2:.5 C#3:.5 A2:.5 | "
             "G2:.5 B2:.5 D3:.5 B2:.5 D3:.5 F#3:.5 A3:.5 F#3:.5 | G2:.5 B2:.5 D3:.5 B2:.5 A2:.5 C#3:.5 E3:.5 C#3:.5 | ")
CANON_R = ("r:16 | F#5:2 E5:2 | D5:2 C#5:2 | B4:2 A4:2 | B4:2 C#5:2 | D5:2 C#5:2 | B4:2 A4:2 | G4:2 F#4:2 | G4:2 E4:2 | "
           "D5:.5 F#5:.5 A5:.5 G5:.5 F#5:.5 D5:.5 F#5:.5 E5:.5 | D5:.5 B4:.5 D5:.5 A4:.5 G4:.5 B4:.5 A4:.5 G4:.5 | "
           "F#4:.5 D4:.5 E4:.5 C#5:.5 D5:.5 F#5:.5 A5:.5 A4:.5 | B4:.5 G4:.5 A4:.5 F#4:.5 D4:.5 D5:.5 D5:.75 C#5:.25 | D5+F#5:4")
CANON_L = CANON_BASS + CANON_BASS + CANON_BASS + CANON_ARP + "D3+A3:4"

# More tunes that belong to everyone, in plain two-hand arrangements written for this app.
JINGLE_A = "E4 E4 E4:2 | E4 E4 E4:2 | E4 G4 C4:1.5 D4:.5 | E4:4 | F4 F4 F4:1.5 F4:.5 | F4 E4 E4 E4:.5 E4:.5 | "
JINGLE_R = JINGLE_A + "E4 D4 D4 E4 | D4:2 G4:2 | " + JINGLE_A + "G4 G4 F4 D4 | C4:4"
JINGLE_LA = "C3+G3:4 | C3+G3:4 | C3+G3:4 | C3+G3:4 | F3+A3:4 | C3+G3:4 | "
JINGLE_L = JINGLE_LA + "G2+D3:4 | G2+D3:4 | " + JINGLE_LA + "G2+D3:4 | C3+G3:4"
DECK_A = "G4:1.5 F4:.5 E4 D4 | C4 D4 E4 C4 | D4:.5 E4:.5 F4:.5 D4:.5 E4:1.5 D4:.5 | C4 B3 C4:2 | "
DECK_R = (DECK_A + DECK_A + "D4:1.5 E4:.5 F4 D4 | E4:1.5 F4:.5 G4 D4 | E4:.5 F#4:.5 G4 A4:.5 B4:.5 C5 | B4 A4 G4:2 | "
          "G4:1.5 F4:.5 E4 D4 | C4 D4 E4 C4 | A4:.5 A4:.5 A4:.5 A4:.5 G4:1.5 F4:.5 | E4 D4 C4:2")
DECK_LA = "C3+G3:4 | C3+G3:4 | G2+D3:2 C3+G3:2 | G2+D3:2 C3+G3:2 | "
DECK_L = (DECK_LA + DECK_LA + "G2+D3:4 | C3+G3:2 G2+D3:2 | C3+G3:2 D3+A3:2 | G2+D3:4 | "
          "C3+G3:4 | C3+G3:4 | F3+A3:2 C3+G3:2 | G2+D3:2 C3+G3:2")
JOY_R = ("C5:2 B4:1.5 A4:.5 | G4:3 F4 | E4:2 D4:2 | C4:3 G4 | A4:3 A4 | B4:3 B4 | C5:3 C5 | C5 B4 A4 G4 | "
         "G4:1.5 F4:.5 E4 C5 | C5 B4 A4 G4 | G4:1.5 F4:.5 E4 E4 | E4 E4 E4 E4:.5 F4:.5 | G4:3 F4:.5 E4:.5 | "
         "D4 D4 D4 D4:.5 E4:.5 | F4:3 E4:.5 D4:.5 | C4 C5:2 A4 | G4:1.5 F4:.5 E4 F4 | E4:2 D4:2 | C4:4")
JOY_L = ("C3+G3:4 | C3+G3:4 | C3+G3:2 G2+D3:2 | C3+G3:4 | F3+A3:4 | G2+D3:4 | C3+G3:4 | C3+G3:4 | C3+G3:4 | C3+G3:4 | "
         "C3+G3:4 | C3+G3:4 | C3+G3:4 | G2+D3:4 | G2+D3:4 | C3+G3:2 F3+A3:2 | C3+G3:4 | C3+G3:2 G2+D3:2 | C3+G3:4")
SAINTS_R = ("r C4 E4 F4 | G4:4 | r C4 E4 F4 | G4:4 | r C4 E4 F4 | G4:2 E4:2 | C4:2 E4:2 | D4:4 | "
            "r E4 E4 D4 | C4:3 C4 | E4:2 G4:2 | G4 F4:3 | r:2 E4 F4 | G4:2 E4:2 | C4:2 D4:2 | C4:4")
SAINTS_L = ("C3+G3:4 | C3+G3:4 | C3+G3:4 | C3+G3:4 | C3+G3:4 | C3+G3:4 | C3+G3:4 | G2+D3:4 | "
            "C3+G3:4 | C3+G3:4 | C3+G3:4 | F3+A3:4 | F3+A3:2 C3+G3:2 | C3+G3:4 | C3+G3:2 G2+D3:2 | C3+G3:4")

AULD_R = ("r:3 G3 | C4:1.5 C4:.5 C4 E4 | D4:1.5 C4:.5 D4 E4 | C4:1.5 C4:.5 E4 G4 | A4:3 A4 | G4:1.5 E4:.5 E4 C4 | "
          "D4:1.5 C4:.5 D4 E4 | C4:1.5 A3:.5 A3 G3 | C4:3 A4 | G4:1.5 E4:.5 E4 C4 | D4:1.5 C4:.5 D4 A4 | "
          "G4:1.5 E4:.5 E4 G4 | A4:3 A4 | G4:1.5 E4:.5 E4 C4 | D4:1.5 C4:.5 D4 E4 | C4:1.5 A3:.5 A3 G3 | C4:4")
AULD_LA = "C3+G3:4 | G2+D3:4 | C3+G3:4 | F2+C3:4 | C3+G3:4 | G2+D3:4 | F2+C3:2 G2+D3:2 | C3+G3:4 | "
AULD_L = "r:4 | " + AULD_LA + AULD_LA.rstrip(" |")
SILENT_A = "G4:1.5 A4:.5 G4 | E4:3 | G4:1.5 A4:.5 G4 | E4:3 | D5:2 D5 | B4:3 | C5:2 C5 | G4:3 | "
SILENT_B = "A4:2 A4 | C5:1.5 B4:.5 A4 | G4:1.5 A4:.5 G4 | E4:3 | "
SILENT_R = SILENT_A + SILENT_B + SILENT_B + "D5:2 D5 | F5:1.5 D5:.5 B4 | C5:3 | E5:3 | C5 G4 E4 | G4:1.5 F4:.5 D4 | C4:3 | C4:3"
SILENT_L = ("C3+G3:3 | C3+G3:3 | C3+G3:3 | C3+G3:3 | G2+D3:3 | G2+D3:3 | C3+G3:3 | C3+G3:3 | "
            "F2+C3:3 | F2+C3:3 | C3+G3:3 | C3+G3:3 | F2+C3:3 | F2+C3:3 | C3+G3:3 | C3+G3:3 | "
            "G2+D3:3 | G2+D3:3 | C3+G3:3 | C3+G3:3 | C3+G3:3 | G2+D3:3 | C3+G3:3 | C3+G3:3")
GRACE_A = "C4:2 E4:.5 C4:.5 | E4:2 D4 | C4:2 A3 | G3:2 G3 | C4:2 E4:.5 C4:.5 | E4:2 D4 | "
GRACE_R = "r:2 G3 | " + GRACE_A + "G4:3 | G4:2 E4 | G4:2 E4:.5 C4:.5 | E4:2 D4 | C4:2 A3 | G3:2 G3 | C4:2 E4:.5 C4:.5 | E4:2 D4 | C4:3 | C4:3"
GRACE_L = ("r:3 | C3+G3:3 | C3+G3:3 | F2+C3:3 | C3+G3:3 | C3+G3:3 | G2+D3:3 | C3+G3:3 | C3+G3:3 | "
           "C3+G3:3 | C3+G3:3 | F2+C3:3 | C3+G3:3 | C3+G3:3 | G2+D3:3 | C3+G3:3 | C3+G3:3")
BIRTHDAY_R = ("r:2 G4:.75 G4:.25 | A4 G4 C5 | B4:2 G4:.75 G4:.25 | A4 G4 D5 | C5:2 G4:.75 G4:.25 | G5 E5 C5 | "
              "B4 A4 F5:.75 F5:.25 | E5 C5 D5 | C5:3")
BIRTHDAY_L = "r:3 | C3+G3:3 | G2+D3:3 | G2+D3:3 | C3+G3:3 | C3+G3:3 | F2+C3:3 | C3+G3:2 G2+D3:1 | C3+G3:3"


def prelude():
    """The opening of Bach's Prelude in C: each bar is one broken chord, played twice."""
    bars = ["C4 E4 G4 C5 E5", "C4 D4 A4 D5 F5", "B3 D4 G4 D5 F5", "C4 E4 G4 C5 E5", "C4 E4 A4 E5 A5",
            "C4 D4 F#4 A4 D5", "B3 D4 G4 D5 G5", "B3 C4 E4 G4 C5", "C4 E4 G4 C5 E5"]
    right, left = [], []
    for bar in bars:
        a, b, c, d, e = bar.split()
        right.append(" ".join([f"r:.5 {c}:.25 {d}:.25 {e}:.25 {c}:.25 {d}:.25 {e}:.25"] * 2))
        left.append(" ".join([f"{a}:.25 {b}:1.75"] * 2))
    return " | ".join(right) + " | E4+G4+C5:4", " | ".join(left) + " | C3+C4:4"


PRELUDE_R, PRELUDE_L = prelude()

# The last field marks a lesson that comes with the song pack; the others are free to everyone.
LESSONS = [
    ("Twinkle, Twinkle, Little Star", "First lesson · very easy", 96, TWINKLE_R, TWINKLE_L, (0, "major"), False),
    ("Jingle Bells", "Easy · Christmas", 112, JINGLE_R, JINGLE_L, (0, "major"), False),
    ("Ode to Joy (Beethoven)", "Easy", 104, ODE_R, ODE_L, (0, "major"), False),
    ("Canon in D (Pachelbel)", "Showcase · both hands", 66, CANON_R, CANON_L, (2, "major"), False),
    ("Für Elise, opening (Beethoven)", "A step up", 120, ELISE_R, ELISE_L, (9, "minor"), False),
    ("Joy to the World", "Christmas · both hands", 100, JOY_R, JOY_L, (0, "major"), True),
    ("Deck the Halls", "Christmas · lively", 116, DECK_R, DECK_L, (0, "major"), True),
    ("Happy Birthday", "Easy · for the next party", 100, BIRTHDAY_R, BIRTHDAY_L, (0, "major"), True),
    ("Amazing Grace", "Easy · slow and beautiful", 84, GRACE_R, GRACE_L, (0, "major"), True),
    ("Prelude in C, opening (Bach)", "Classic · flowing", 66, PRELUDE_R, PRELUDE_L, (0, "major"), True),
    ("Silent Night", "Christmas · gentle", 92, SILENT_R, SILENT_L, (0, "major"), True),
    ("Auld Lang Syne", "For New Year", 100, AULD_R, AULD_L, (0, "major"), True),
    ("When the Saints Go Marching In", "Easy · swing along", 112, SAINTS_R, SAINTS_L, (0, "major"), True),
]


# The first four lessons keep the address they were given in version 3, so progress people have saved still fits.
FIRST = {"Twinkle, Twinkle, Little Star", "Ode to Joy (Beethoven)", "Canon in D (Pachelbel)", "Für Elise, opening (Beethoven)"}


def lesson_id(title: str) -> str:
    return hashlib.md5(f"starter:{3 if title in FIRST else VERSION}:{title}".encode()).hexdigest()


def tone(notes, sr=22050):
    """A plain rendering of the notes, only so that the beat finder has something to listen to."""
    end = max(n["offset_time"] for n in notes) + 1.0
    out = np.zeros(int(end * sr), dtype=np.float32)
    for n in notes:
        f = 440.0 * 2 ** ((n["midi_note"] - 69) / 12)
        t = np.arange(int(min(1.2, n["offset_time"] - n["onset_time"] + 0.4) * sr)) / sr
        w = (np.sin(2 * np.pi * f * t) + 0.4 * np.sin(4 * np.pi * f * t)) * np.exp(-4 * t) * 0.2
        i = int(n["onset_time"] * sr)
        out[i:i + len(w)] += w[: len(out) - i]
    return out


def build():
    import notation
    import pipeline

    for order, (title, level, bpm, right, left, key, premium) in enumerate(LESSONS):
        job_id = lesson_id(title)
        have = store.load(job_id)
        if have:
            if have.get("starter") != order + 1 or have.get("premium") != premium:
                have["starter"], have["premium"] = order + 1, premium
                store.save(have)
            continue
        notes = sorted(line(right, bpm, 0.5, 84) + line(left, bpm, 0.5, 62), key=lambda n: (n["onset_time"], n["midi_note"]))
        d = store.JOBS / job_id
        d.mkdir(parents=True, exist_ok=True)
        analysis = notation.analyze(notes, tone(notes), 22050, title, key)
        pipeline.write_midi(notes, [], analysis["tempo"], d / "piano.mid")
        summary = pipeline.write_notation(d, notes, analysis)
        store.save({"id": job_id, "status": "done", "progress": 1.0, "error": None, "title": title, "mode": "solo",
                    "created": time.time(), "library": True, "starter": order + 1, "level": level, "premium": premium,
                    "duration": round(max(n["offset_time"] for n in notes) + 1.0, 2), "note_count": len(notes),
                    **summary, "stems": [], "has_video": False, "kind": "solo piano", "transcribed_from": "written",
                    "warning": None, "rev": 3 if title in FIRST else VERSION})
    # lessons from an earlier version are let go
    keep = {lesson_id(t[0]) for t in LESSONS}
    for j in store.all_jobs():
        if j.get("starter") and j["id"] not in keep:
            j["library"] = False
            j["created"] = 0
            store.save(j)
