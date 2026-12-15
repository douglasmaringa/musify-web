"""Turns transcribed note events into readable piano notation.

Input: note events in seconds (from the transcription model) and the audio they
came from. Output: key, tempo, time signature, a chord chart, bar start times
and a MusicXML grand-staff score.

The score is deliberately simplified: onsets snap to a sixteenth-note grid, each
hand becomes one rhythmic line of notes and chords, and a note stops when the
next one in the same hand starts. That reads far better than a literal dump of
every overlapping note, and it is what a person would write down first.
"""
from __future__ import annotations

import math
from collections import defaultdict

import numpy as np

GRID = 0.25  # sixteenth note, in quarter-note beats
CLEAN_DURS = [0.25, 0.5, 0.75, 1.0, 1.5, 2.0, 3.0, 4.0]
SPLIT = 60  # middle C: below is the left hand
MAX_CHORD = 5

FLAT_NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]
SHARP_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]

CHORD_TEMPLATES = [
    ("", (0, 4, 7)),
    ("m", (0, 3, 7)),
    ("7", (0, 4, 7, 10)),
    ("maj7", (0, 4, 7, 11)),
    ("m7", (0, 3, 7, 10)),
    ("dim", (0, 3, 6)),
    ("sus4", (0, 5, 7)),
    ("aug", (0, 4, 8)),
]


# ------------------------------------------------------------------ beats

def detect_beats(audio: np.ndarray, sr: int):
    """Tempo in BPM and beat times in seconds, with the tempo folded into 70-160."""
    import librosa

    length_s = max(1.0, len(audio) / sr)
    try:
        tempo, beat_times = librosa.beat.beat_track(y=audio, sr=sr, units="time")
        beat_times = np.asarray(beat_times, dtype=float)
        tempo = float(np.atleast_1d(tempo)[0])
    except Exception:
        tempo, beat_times = 0.0, np.array([])
    beat_times = np.unique(beat_times[np.isfinite(beat_times)])
    if len(beat_times) < 4:
        bpm = tempo if np.isfinite(tempo) and 40 < tempo < 220 else 100.0
        return float(bpm), np.arange(0.0, length_s + 60.0 / bpm, 60.0 / bpm)

    tempo = 60.0 / float(np.median(np.diff(beat_times)))
    # Beat trackers often lock onto double or half time: fold into a readable range.
    while tempo >= 160 and len(beat_times) > 8:
        beat_times = beat_times[::2]
        tempo /= 2.0
    while tempo < 70:
        mid = (beat_times[:-1] + beat_times[1:]) / 2.0
        beat_times = np.sort(np.concatenate([beat_times, mid]))
        tempo *= 2.0
    return float(tempo), beat_times


class BeatMap:
    """Converts between seconds and beat numbers along a tracked beat grid."""

    def __init__(self, beat_times: np.ndarray):
        self.t = np.asarray(beat_times, dtype=float)
        self.i = np.arange(len(self.t), dtype=float)
        self.med = float(np.median(np.diff(self.t))) if len(self.t) > 1 else 0.6
        if not np.isfinite(self.med) or self.med <= 0:
            self.med = 0.6

    def to_beat(self, sec: float) -> float:
        if sec <= self.t[0]:
            return (sec - self.t[0]) / self.med
        if sec >= self.t[-1]:
            return self.i[-1] + (sec - self.t[-1]) / self.med
        return float(np.interp(sec, self.t, self.i))

    def to_sec(self, beat: float) -> float:
        if beat <= 0:
            return self.t[0] + beat * self.med
        if beat >= self.i[-1]:
            return self.t[-1] + (beat - self.i[-1]) * self.med
        return float(np.interp(beat, self.i, self.t))


# --------------------------------------------------------------- quantize

def _snap(x: float, grid: float = GRID) -> float:
    return round(x / grid) * grid


def _clean_dur(d: float, gap: float, grid: float = GRID) -> float:
    """The tidy note length nearest to d that still fits before the next note."""
    fits = [c for c in CLEAN_DURS if grid - 1e-9 <= c <= gap + 1e-9] or [grid]
    return min(fits, key=lambda c: abs(c - d))


def _bar_profile(raw, n_lags=(2, 3, 4, 6, 8)):
    """Autocorrelation of low-note weight per beat: bass notes tend to mark bars."""
    pitches = np.array([e["pitch"] for e in raw])
    cut = min(55, np.percentile(pitches, 35))
    low = [e for e in raw if e["pitch"] <= cut] or raw
    b0 = int(math.floor(min(e["on"] for e in low)))
    n = int(math.ceil(max(e["on"] for e in low))) - b0 + 2
    w = np.zeros(n)
    for e in low:
        w[int(round(e["on"])) - b0] += e["vel"] / 127.0
    w = w - w.mean()
    denom = float(np.dot(w, w)) or 1.0
    ac = {L: (float(np.dot(w[:-L], w[L:])) / denom if n > L * 3 else 0.0) for L in n_lags}
    return ac, low


def choose_meter(raw, tempo: float):
    """(beats per bar, halve tempo?) from how often the low notes come round. 4/4 unless triple time is clear."""
    ac, _ = _bar_profile(raw)
    six = ac[6] > 0.15 and ac[6] > max(ac[4], ac[8]) * 1.15
    if six and ac[6] > ac[3] * 1.15 and tempo / 2 >= 55:
        return 3, True   # six tracked beats per bar at a quick tempo: a 3/4 bar that was counted in eighths
    if six or (ac[3] > 0.2 and ac[3] > ac[4] * 1.3 and ac[6] >= ac[8]):
        return 3, False
    return 4, False


def _phase(raw, num):
    """Which beat (0..num-1) the bars start on: where the low notes pile up."""
    _, low = _bar_profile(raw)
    score = np.zeros(num)
    for e in low:
        score[int(round(e["on"])) % num] += e["vel"] / 127.0
    return int(np.argmax(score))


def quantize(note_events, beats: BeatMap):
    """Events -> (notes in beats, beats per bar, shift in beats, beat map used)."""
    def place(bm, grid=GRID):
        out = []
        for ev in note_events:
            on = bm.to_beat(float(ev["onset_time"]))
            off = bm.to_beat(float(ev["offset_time"]))
            out.append({
                "i": len(out),
                "pitch": int(ev["midi_note"]), "start": _snap(on, grid),
                "raw": max(grid, off - on), "vel": int(ev.get("velocity", 64) or 64),
                "on": on, "off": max(off, on + 0.05),
            })
        return out

    raw = place(beats)
    if not raw:
        return [], 4, 0.0, beats
    num, halve = choose_meter(raw, 60.0 / beats.med)
    if halve and len(beats.t) > 8:
        start = _phase(raw, 2)
        beats = BeatMap(beats.t[start::2])
        raw = place(beats)
    # Few notes truly fall between eighths: then those that do are timing wobble, and an eighth-note grid reads cleaner.
    off_grid = sum(1 for e in raw if int(round(e["start"] / GRID)) % 2 == 1) / len(raw)
    grid = 0.5 if off_grid < 0.2 else GRID
    if grid != GRID:
        raw = place(beats, grid)
    for e in raw:
        e["grid"] = grid
    phase = _phase(raw, num)
    first = min(e["start"] for e in raw)
    shift = phase + math.floor((first - phase) / num) * num
    for e in raw:
        e["start"] = max(0.0, e["start"] - shift)
    return raw, num, float(shift), beats


def to_lines(evs):
    """Per hand: one rhythmic line of (start, dur, [pitches], velocity)."""
    by_hand = {"T": defaultdict(list), "B": defaultdict(list)}
    for e in evs:
        by_hand["T" if e["pitch"] >= SPLIT else "B"][e["start"]].append(e)
    lines = {}
    for hand, groups in by_hand.items():
        starts = sorted(groups)
        line = []
        for i, s in enumerate(starts):
            g = groups[s]
            longest = max(x["raw"] for x in g)
            gap = starts[i + 1] - s if i + 1 < len(starts) else 4.0
            dur = _clean_dur(longest, gap, g[0].get("grid", GRID))
            # Loudest notes win when a chord is too thick to read.
            keep = sorted(g, key=lambda x: -x["vel"])[:MAX_CHORD]
            pitches = sorted({x["pitch"] for x in keep})
            line.append((s, dur, pitches, int(np.mean([x["vel"] for x in g]))))
        lines[hand] = line
    return lines


def easy_lines(evs, num: int):
    """A playable reduction: the top note of the right hand as a melody on an eighth-note grid, and one low note
    per half bar (per bar in 3/4) in the left. Returns (lines, indexes of the notes that were kept)."""
    kept = []
    top = {}
    for e in evs:
        if e["pitch"] < SPLIT:
            continue
        s = _snap(e["start"], 0.5)
        cur = top.get(s)
        if cur is None or e["pitch"] > cur["pitch"] or (e["pitch"] == cur["pitch"] and e["vel"] > cur["vel"]):
            top[s] = e
    rh = []
    starts = sorted(top)
    for i, s in enumerate(starts):
        e = top[s]
        gap = starts[i + 1] - s if i + 1 < len(starts) else 4.0
        rh.append((s, _clean_dur(e["raw"], gap, 0.5), [e["pitch"]], e["vel"]))
        kept.append(e["i"])
    win = 2.0 if num == 4 else float(num)
    low = {}
    for e in evs:
        if e["pitch"] >= SPLIT:
            continue
        w = math.floor(e["start"] / win) * win
        cur = low.get(w)
        if cur is None or e["pitch"] < cur["pitch"]:
            low[w] = e
    lh = []
    for w in sorted(low):
        lh.append((w, win if win <= 3 else 2.0, [low[w]["pitch"]], low[w]["vel"]))
        kept.append(low[w]["i"])
    return {"T": rh, "B": lh}, sorted(set(kept))


# ------------------------------------------------------------------ chords

def _key_from_histogram(evs):
    """Krumhansl-Schmuckler key estimate: (tonic pitch class, 'major'|'minor')."""
    major = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
    minor = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
    hist = np.zeros(12)
    for e in evs:
        hist[e["pitch"] % 12] += e["off"] - e["on"]
    if hist.sum() == 0:
        return 0, "major"
    best = (-2.0, 0, "major")
    for tonic in range(12):
        rolled = np.roll(hist, -tonic)
        for mode, prof in (("major", major), ("minor", minor)):
            r = float(np.corrcoef(rolled, prof)[0, 1])
            if r > best[0]:
                best = (r, tonic, mode)
    return best[1], best[2]


def _sharps_for(tonic: int, mode: str) -> int:
    major_tonic = tonic if mode == "major" else (tonic + 3) % 12
    return {0: 0, 7: 1, 2: 2, 9: 3, 4: 4, 11: 5, 6: 6, 1: -5, 8: -4, 3: -3, 10: -2, 5: -1}[major_tonic]


def detect_chords(evs, num: int, shift: float, beats: BeatMap, use_flats: bool):
    """A chord name per half bar (per bar in 3/4), merged when it repeats."""
    if not evs:
        return []
    names = FLAT_NAMES if use_flats else SHARP_NAMES
    win = 2.0 if num == 4 else float(num)
    end = max(e["off"] for e in evs) - shift
    out, last = [], None
    w0 = 0.0
    while w0 < end:
        w1 = w0 + win
        pcs = np.zeros(12)
        lowest = None
        for e in evs:
            a, b = e["on"] - shift, e["off"] - shift
            ov = min(b, w1) - max(a, w0)
            if ov <= 0:
                continue
            pcs[e["pitch"] % 12] += ov * (1.5 if e["pitch"] < 55 else 1.0)
            if lowest is None or e["pitch"] < lowest:
                lowest = e["pitch"]
        if np.count_nonzero(pcs > 0.05 * (pcs.sum() or 1)) >= 2:
            total = pcs.sum()
            best = (-1e9, None)
            for root in range(12):
                for suffix, tpl in CHORD_TEMPLATES:
                    inside = sum(pcs[(root + iv) % 12] for iv in tpl)
                    missing = sum(1 for iv in tpl if pcs[(root + iv) % 12] < 0.03 * total)
                    score = inside - 0.6 * (total - inside) - 0.12 * total * missing
                    score -= 0.03 * total * (len(tpl) - 3)
                    if lowest is not None and lowest % 12 == root:
                        score += 0.1 * total
                    if score > best[0]:
                        best = (score, names[root] + suffix)
            name = best[1]
            if name and name != last:
                out.append({"time": round(float(max(0.0, beats.to_sec(w0 + shift))), 2), "name": name})
                last = name
        w0 = w1
    return out


# ------------------------------------------------------------------- score

def build_score(lines, num: int, tempo_bpm: float, sharps: int, title: str | None, bars_len: float | None = None):
    from music21 import chord as m21chord
    from music21 import clef, key, layout, metadata, meter
    from music21 import note as m21note
    from music21 import pitch as m21pitch
    from music21 import stream
    from music21 import tempo as m21tempo

    total = 0.0
    for line in lines.values():
        for s, d, _, _ in line:
            total = max(total, s + d)
    total = max(num, math.ceil(total / num) * num)
    if bars_len:  # the same number of bars as another version of this score, so bar numbers line up
        total = max(total, bars_len)

    def spell(midi: int):
        p = m21pitch.Pitch(midi)
        if p.accidental is not None and p.accidental.alter == 0:
            p.accidental = None  # a plain note: let the key signature decide what is printed
        elif sharps < 0 and p.accidental is not None and p.accidental.alter > 0:
            p = p.getEnharmonic()
        return p

    parts = []
    for hand, cl in (("T", clef.TrebleClef()), ("B", clef.BassClef())):
        part = stream.PartStaff()
        part.insert(0, cl)
        part.insert(0, key.KeySignature(sharps))
        part.insert(0, meter.TimeSignature(f"{num}/4"))
        part.partName = part.partAbbreviation = ""
        if hand == "T":
            part.insert(0, m21tempo.MetronomeMark(number=int(round(tempo_bpm))))
        for s, d, pitches, vel in lines.get(hand, []):
            ps = [spell(p) for p in pitches]
            el = m21note.Note(ps[0]) if len(ps) == 1 else m21chord.Chord(ps)
            el.quarterLength = d
            el.volume.velocity = vel
            part.insert(s, el)
        part.makeRests(refStreamOrTimeRange=[0.0, total], fillGaps=True, inPlace=True)
        part.makeNotation(inPlace=True)  # bars, ties over barlines, beams, accidentals
        parts.append(part)

    score = stream.Score()
    score.insert(0, metadata.Metadata())
    score.metadata.movementName = title or "Piano transcription"
    score.metadata.composer = "Transcribed by Musify"
    for p in parts:
        score.insert(0, p)
    score.insert(0, layout.StaffGroup(parts, symbol="brace"))
    return score, total


def analyze(note_events, audio: np.ndarray, sr: int, title: str | None = None, key: tuple | None = None):
    """Everything the app shows besides the raw notes. `audio` is used for beats."""
    tempo, beat_times = detect_beats(audio, sr)
    beats = BeatMap(beat_times)
    evs, num, shift, beats = quantize(note_events, beats)
    tempo = 60.0 / beats.med
    result = {
        "key": None, "tempo": int(round(tempo)), "time_signature": f"{num}/4",
        "chords": [], "measures": [], "musicxml": None,
        "beats": [round(float(x), 3) for x in beats.t], "musicxml_easy": None, "easy": [],
    }
    result["beats"] = [round(float(x), 3) for x in beats.t]
    if not evs:
        return result

    tonic, mode = key or _key_from_histogram(evs)   # a written-out lesson knows its own key
    sharps = _sharps_for(tonic, mode)
    use_flats = sharps < 0
    tonic_name = (FLAT_NAMES if use_flats else SHARP_NAMES)[tonic]
    result["key"] = f"{tonic_name} {mode}"
    result["chords"] = detect_chords(evs, num, shift, beats, use_flats)

    lines = to_lines(evs)
    score, total = build_score(lines, num, tempo, sharps, title)
    result["measures"] = [round(float(beats.to_sec(b + shift)), 3) for b in np.arange(0, total, num)]

    from music21.musicxml.m21ToXml import GeneralObjectExporter

    result["musicxml"] = GeneralObjectExporter(score).parse().decode("utf-8")
    try:
        simple, kept = easy_lines(evs, num)
        if simple["T"] or simple["B"]:
            easy_score, _ = build_score(simple, num, tempo, sharps, (title or "Piano transcription") + " (easy)", total)
            result["musicxml_easy"] = GeneralObjectExporter(easy_score).parse().decode("utf-8")
            result["easy"] = kept
    except Exception as e:  # the full score stands on its own
        print(f"easy arrangement failed: {e!r}", flush=True)
    return result
