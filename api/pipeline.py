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
# In a band recording, a piano signal with less than this share of the energy is mostly bleed from other
# instruments: the app says so, notes are not pulled in from the other tracks, and stray notes are filtered harder.
PIANO_FLOOR = 0.05
# Drums plus bass under this share of the energy: there is no rhythm section.
BAND_FLOOR = 0.03
# Vocals under this share: nobody is singing.
VOCAL_FLOOR = 0.02
# In a band recording, how strongly the piano signal must show a key before a note from the wider signal is kept.
TRACE = 0.03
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
        msg = (e.stderr or b"").decode("utf-8", "replace")
        if "does not contain any stream" in msg or "matches no streams" in msg or "Output file" in msg or "output files" in msg:
            raise JobError("This video has no sound in it, so there is nothing to make a lesson from. Please choose one with music.")
        raise JobError("We could not read this file. It may be damaged, protected (bought music is sometimes locked), "
                       "or not a sound or video file. MP3, M4A, WAV, MP4 and MOV always work.")
    wav = np.frombuffer(raw, dtype=np.float32)
    if wav.size < SR:  # under half a second of stereo
        raise JobError("This file is too short, or has no sound in it. Please choose a song of at least a few seconds.")
    return wav[: wav.size // 2 * 2].reshape(-1, 2).T.copy()


def has_video(path: Path) -> bool:
    """True when the file carries moving pictures (a cover image inside an MP3 does not count)."""
    try:
        err = subprocess.run([ffmpeg_bin(), "-nostdin", "-hide_banner", "-i", str(path)],
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE).stderr.decode("utf-8", "replace")
    except Exception:
        return False
    for line in err.splitlines():
        if "Video:" in line and "attached pic" not in line and not any(c in line for c in ("mjpeg", "png", "bmp")):
            return True
    return False


def write_video(path: Path, out: Path) -> bool:
    """A small, silent copy for the web: 720p at most, H.264, ready to stream. The sound comes from the tracks."""
    try:
        _run([ffmpeg_bin(), "-nostdin", "-v", "error", "-y", "-i", str(path), "-t", str(MAX_SECONDS + 5),
              "-map", "0:v:0", "-an", "-vf", "scale=-2:'min(720,ih)',fps=30,format=yuv420p",
              "-c:v", "libx264", "-preset", "veryfast", "-crf", "27", "-movflags", "+faststart", str(out)])
        return out.exists() and out.stat().st_size > 10_000
    except Exception as e:
        print(f"video copy failed: {e!r}", flush=True)
        return False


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


def merge_notes(primary, extra, accept=None):
    """Adds to `primary` the notes of `extra` that it does not already have (same key, started within a tenth of a
    second or while the other is still sounding). `accept(note)` can veto an addition. Returns (notes, how many added)."""
    by_pitch = {}
    for n in primary:
        by_pitch.setdefault(n["midi_note"], []).append(n)
    out, added = list(primary), 0
    for n in extra:
        same = by_pitch.setdefault(n["midi_note"], [])
        on = n["onset_time"]
        if any(abs(on - m["onset_time"]) < 0.1 or m["onset_time"] <= on < m["offset_time"] - 0.03 for m in same):
            continue
        if accept is not None and not accept(n):
            continue
        out.append(n)
        same.append(n)
        added += 1
    out.sort(key=lambda e: (e["onset_time"], e["midi_note"]))
    return out, added


def write_notation(job_dir: Path, notes, analysis) -> dict:
    """Writes everything that depends on the notation (scores, pages, notes with their easy-mode flag) and returns
    the fields that go into the job. Used after processing, and again whenever the notation code changes."""
    import engrave

    out = {"key": analysis["key"], "tempo": analysis["tempo"], "time_signature": analysis["time_signature"],
           "chords": analysis["chords"], "measures": analysis["measures"], "beats": analysis["beats"],
           "has_score": bool(analysis["musicxml"]), "score_pages": {}, "easy_pages": {},
           "easy_count": len(analysis["easy"])}
    for key, name, field in (("musicxml", "score", "score_pages"), ("musicxml_easy", "score_easy", "easy_pages")):
        if not analysis.get(key):
            continue
        (job_dir / f"{name}.musicxml").write_text(analysis[key], encoding="utf-8")
        try:  # the pages the app shows; without them it falls back to drawing the MusicXML itself
            out[field] = engrave.engrave(analysis[key], job_dir / name)
        except Exception as e:
            print(f"engraving {name} failed: {e!r}", flush=True)
    easy = set(analysis["easy"])
    front = [{"midi": n["midi_note"], "time": round(n["onset_time"], 3),
              "duration": round(n["offset_time"] - n["onset_time"], 3),
              "velocity": round(n["velocity"] / 127.0, 3), **({"easy": 1} if i in easy else {})}
             for i, n in enumerate(notes)]
    (job_dir / "notes.json").write_text(json.dumps(front), encoding="utf-8")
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
    # The picture is converted in the background while the audio work goes on.
    video_pool = ThreadPoolExecutor(max_workers=1)
    video_job = video_pool.submit(write_video, source, job_dir / "video.mp4") if has_video(source) else None

    stems_dir = job_dir / "stems"
    stems_written, piano_share, source_used, kind = [], None, "original", "solo piano"
    piano_wav, wide_wav = wav, None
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
        # The separation model is not consistent: for stretches of a song it moves the piano out of its "piano"
        # output into "other" or "guitar", and its "vocals" output can carry piano away with it. So no single
        # signal has every note. Outside solo piano, notes are read from two signals and merged (see below).
        if band < BAND_FLOOR and share["vocals"] < VOCAL_FLOOR:
            kind = "solo piano"            # notes come from the original; the stems are not worth offering
            todo = []
        elif band < BAND_FLOOR:
            kind = "piano and voice"
            piano_wav, wide_wav = stems["piano"], wav - stems["vocals"]
            source_used = "isolated piano, merged with everything except the vocals"
            todo = [("piano", wide_wav), ("vocals", stems["vocals"])]
        else:
            kind = "band"
            piano_wav, wide_wav = stems["piano"], stems["piano"] + stems["other"] + stems["guitar"]
            source_used = "isolated piano, merged with the other melodic tracks where the piano shows through"
            todo = [(n, stems[n]) for n in models.STEMS if n == "piano" or share[n] >= STEM_FLOOR]
            todo.append(("backing", wav - stems["piano"]))
        with ThreadPoolExecutor(max_workers=8) as pool:  # each is its own ffmpeg process
            list(pool.map(lambda a: write_mp3(a[1], stems_dir / f"{a[0]}.mp3"), todo))
        stems_written = [n for n, _ in todo]
        del stems, todo

    report("transcribing", 0.0)
    from_stem = source_used != "original"
    rescued = 0
    if wide_wav is None:
        raw_notes, pedals = models.transcribe(to_mono16k(piano_wav), lambda p: report("transcribing", p))
        notes = clean_notes(raw_notes, from_stem)
    else:
        raw_notes, pedals, frames = models.transcribe(to_mono16k(piano_wav), lambda p: report("transcribing", p / 2),
                                                      want_frames=True)
        wide_notes = []
        if not (kind == "band" and piano_share is not None and piano_share < PIANO_FLOOR):
            wide_notes, _ = models.transcribe(to_mono16k(wide_wav), lambda p: report("transcribing", 0.5 + p / 2))
        accept = None
        weak = kind == "band" and piano_share is not None and piano_share < PIANO_FLOOR
        if weak:
            raw_notes = [n for n in raw_notes if int(n.get("velocity", 0) or 0) >= 30]
            source_used = "isolated piano"
        elif kind == "band":
            # Other instruments are playing: a note from the wider signal counts only where the piano signal shows at
            # least a trace of that key around that moment (the model's own threshold for "sounding" is 0.1).
            def accept(n, frames=frames):
                i = int(n["onset_time"] * 100)
                seg = frames[max(0, i - 10): i + 25, n["midi_note"] - 21]
                return seg.size > 0 and float(seg.max()) >= TRACE
        notes, rescued = merge_notes(clean_notes(raw_notes, True), clean_notes(wide_notes, True), accept)
        del frames
    del piano_wav, wide_wav

    report("analyzing", 0.2)
    beat_audio = librosa.resample(wav.mean(0), orig_sr=SR, target_sr=22050)
    analysis = notation.analyze(notes, beat_audio, 22050, title)
    report("analyzing", 0.8)

    write_midi(notes, pedals, analysis["tempo"], job_dir / "piano.mid")
    summary = write_notation(job_dir, notes, analysis)

    video_ok = bool(video_job and video_job.result())
    video_pool.shutdown(wait=False)

    warning = None
    if kind == "band" and piano_share is not None and piano_share < PIANO_FLOOR:
        warning = "Very little piano was found in this recording. The notes shown are likely other instruments, such as guitar, bleeding into the piano track."
    elif not notes:
        warning = "No piano notes were detected."

    return {
        "duration": round(seconds, 2),
        "note_count": len(notes),
        **summary,
        "stems": stems_written, "has_video": video_ok,
        "piano_share": None if piano_share is None else round(piano_share, 4),
        "transcribed_from": source_used, "kind": kind, "notes_rescued": rescued,
        "warning": warning,
        "seconds_taken": round(time.time() - t0, 1),
    }
