"""One job, start to finish: any audio or video file in; stems, notes, MIDI and
sheet music out. Everything is written into the job's own folder."""
from __future__ import annotations

import json
import subprocess
from concurrent.futures import ThreadPoolExecutor
import time
from pathlib import Path

import numpy as np

import models
import notation

SR = 44100
MAX_SECONDS = 12 * 60
# Below this share of the mix's energy the "piano" stem is only bleed from other instruments.
PIANO_FLOOR = 0.004
# Drums plus bass under this share of the energy: there is no rhythm section.
BAND_FLOOR = 0.03
# Vocals under this share: nobody is singing.
VOCAL_FLOOR = 0.02
# A stem quieter than this is not offered as a track.
STEM_FLOOR = 0.003


class JobError(Exception):
    """A problem with the upload that the person can do something about."""


def _run(cmd, **kw):
    return subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, **kw)


def ffmpeg_bin() -> str:
    """The ffmpeg to use: MUSIFY_FFMPEG, else the one bundled with imageio-ffmpeg, else whatever is installed."""
    import os

    if os.environ.get("MUSIFY_FFMPEG"):
        return os.environ["MUSIFY_FFMPEG"]
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return "ffmpeg"


def decode(path: Path) -> np.ndarray:
    """Any file ffmpeg can read -> stereo float32 (2, n) at 44.1 kHz. Reads a little past the limit at most."""
    try:
        raw = _run([ffmpeg_bin(), "-nostdin", "-v", "error", "-i", str(path), "-vn", "-map", "0:a:0",
                    "-t", str(MAX_SECONDS + 5), "-ac", "2", "-ar", str(SR), "-f", "f32le", "-"]).stdout
    except subprocess.CalledProcessError as e:
        msg = (e.stderr or b"").decode("utf-8", "replace").strip().splitlines()[-1:] or [""]
        raise JobError("This file has no audio that could be read. " + msg[0][:160])
    wav = np.frombuffer(raw, dtype=np.float32)
    if wav.size < SR:  # under half a second of stereo
        raise JobError("This file has no audio track, or it is too short.")
    return wav[: wav.size // 2 * 2].reshape(-1, 2).T.copy()


def write_mp3(wav: np.ndarray, path: Path, bitrate="192k"):
    data = np.clip(wav, -1.0, 1.0).T.astype(np.float32).tobytes()
    _run([ffmpeg_bin(), "-nostdin", "-v", "error", "-y", "-f", "f32le", "-ac", "2", "-ar", str(SR),
          "-i", "-", "-c:a", "libmp3lame", "-b:a", bitrate, str(path)], input=data)


def to_mono16k(wav: np.ndarray) -> np.ndarray:
    import librosa

    return librosa.resample(wav.mean(0), orig_sr=SR, target_sr=16000).astype(np.float32)


def clean_notes(events, from_stem: bool):
    """Drops the ghost notes a separated stem produces: very quiet or very short blips."""
    min_vel, min_len = (14, 0.045) if from_stem else (6, 0.03)
    out = []
    for ev in events:
        on, off = float(ev["onset_time"]), float(ev["offset_time"])
        vel = int(ev.get("velocity", 64) or 64)
        if not (np.isfinite(on) and np.isfinite(off)) or on < 0:
            continue
        if off - on < min_len or vel < min_vel:
            continue
        out.append({"onset_time": on, "offset_time": off, "midi_note": int(ev["midi_note"]), "velocity": vel})
    out.sort(key=lambda e: (e["onset_time"], e["midi_note"]))
    return out


def write_midi(notes, pedals, tempo: float, path: Path):
    import pretty_midi

    pm = pretty_midi.PrettyMIDI(initial_tempo=float(tempo or 120))
    inst = pretty_midi.Instrument(program=0, name="Piano")
    for n in notes:
        inst.notes.append(pretty_midi.Note(velocity=max(1, min(127, n["velocity"])), pitch=n["midi_note"],
                                           start=n["onset_time"], end=max(n["offset_time"], n["onset_time"] + 0.03)))
    for p in pedals or []:
        on, off = float(p["onset_time"]), float(p["offset_time"])
        inst.control_changes.append(pretty_midi.ControlChange(64, 127, on))
        inst.control_changes.append(pretty_midi.ControlChange(64, 0, max(off, on + 0.01)))
    pm.instruments.append(inst)
    pm.write(str(path))


def run(job_dir: Path, source: Path, title: str, mode: str, report):
    """`report(stage, progress 0..1)` is called as the work moves on. Returns the result summary."""
    import librosa

    t0 = time.time()
    report("loading_audio", 0.0)
    wav = decode(source)
    seconds = wav.shape[1] / SR
    if seconds > MAX_SECONDS:
        raise JobError(f"This file is longer than {MAX_SECONDS // 60} minutes. Please upload a shorter one.")
    write_mp3(wav, job_dir / "original.mp3")

    stems_dir = job_dir / "stems"
    stems_written, piano_share, source_used, kind = [], None, "original", "solo piano"
    piano_wav = wav
    if mode != "solo":
        report("separating", 0.0)
        stems = models.separate(wav, lambda p: report("separating", p))
        report("separating", 1.0)
        stems_dir.mkdir(exist_ok=True)
        total = float(np.mean(wav ** 2)) or 1e-12
        share = {n: float(np.mean(stems[n] ** 2)) / total for n in models.STEMS}
        piano_share = share["piano"]
        band = share["drums"] + share["bass"]

        # What kind of recording is this? The separation model often spreads a piano across its "piano", "other"
        # and "guitar" outputs, so with no rhythm section the piano is taken as everything that is not the voice.
        if band < BAND_FLOOR and share["vocals"] < VOCAL_FLOOR:
            kind = "solo piano"            # notes come from the original; the stems are not worth offering
            todo = []
        elif band < BAND_FLOOR:
            kind = "piano and voice"
            piano_wav = wav - stems["vocals"]
            source_used = "everything except the vocals"
            todo = [("piano", piano_wav), ("vocals", stems["vocals"])]
        else:
            kind = "band"
            piano_wav, source_used = stems["piano"], "piano stem"
            todo = [(n, stems[n]) for n in models.STEMS if n == "piano" or share[n] >= STEM_FLOOR]
            todo.append(("backing", wav - stems["piano"]))
        with ThreadPoolExecutor(max_workers=8) as pool:  # each is its own ffmpeg process
            list(pool.map(lambda a: write_mp3(a[1], stems_dir / f"{a[0]}.mp3"), todo))
        stems_written = [n for n, _ in todo]
        del stems, todo

    report("transcribing", 0.0)
    raw_notes, pedals = models.transcribe(to_mono16k(piano_wav), lambda p: report("transcribing", p))
    notes = clean_notes(raw_notes, from_stem=(source_used != "original"))

    report("analyzing", 0.2)
    beat_audio = librosa.resample(wav.mean(0), orig_sr=SR, target_sr=22050)
    analysis = notation.analyze(notes, beat_audio, 22050, title)
    report("analyzing", 0.8)

    write_midi(notes, pedals, analysis["tempo"], job_dir / "piano.mid")
    score_pages = {}
    if analysis["musicxml"]:
        (job_dir / "score.musicxml").write_text(analysis["musicxml"], encoding="utf-8")
        try:  # the pages the app shows; without them it falls back to drawing the MusicXML itself
            import engrave

            score_pages = engrave.engrave(analysis["musicxml"], job_dir / "score")
        except Exception as e:
            print(f"engraving failed: {e!r}", flush=True)
    front = [{"midi": n["midi_note"], "time": round(n["onset_time"], 3),
              "duration": round(n["offset_time"] - n["onset_time"], 3),
              "velocity": round(n["velocity"] / 127.0, 3)} for n in notes]
    (job_dir / "notes.json").write_text(json.dumps(front), encoding="utf-8")

    warning = None
    if kind == "band" and piano_share is not None and piano_share < PIANO_FLOOR:
        warning = "Very little piano was found in this recording, so the notes below may be other instruments bleeding through."
    elif not notes:
        warning = "No piano notes were detected."

    return {
        "duration": round(seconds, 2),
        "note_count": len(notes),
        "key": analysis["key"], "tempo": analysis["tempo"], "time_signature": analysis["time_signature"],
        "chords": analysis["chords"], "measures": analysis["measures"],
        "has_score": bool(analysis["musicxml"]), "score_pages": score_pages,
        "stems": stems_written,
        "piano_share": None if piano_share is None else round(piano_share, 4),
        "transcribed_from": source_used, "kind": kind,
        "warning": warning,
        "seconds_taken": round(time.time() - t0, 1),
    }
