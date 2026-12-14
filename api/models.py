"""The two neural models: stem separation (Demucs) and piano transcription.

Both load once, on first use, and stay in memory. Model files are kept under
MUSIFY_DATA/models so they survive restarts and new releases.

MUSIFY_FAKE_MODELS=1 builds both with random weights, for testing the plumbing
on a machine that cannot download the real ones. The output is then noise.
"""
from __future__ import annotations

import os
import threading
import urllib.request
from pathlib import Path

import numpy as np

DATA = Path(os.environ.get("MUSIFY_DATA", "./data"))
MODELS = DATA / "models"
FAKE = os.environ.get("MUSIFY_FAKE_MODELS") == "1"
SEPARATOR_NAME = os.environ.get("MUSIFY_SEPARATOR", "htdemucs_6s")
STEMS = ["piano", "vocals", "drums", "bass", "guitar", "other"]

CHECKPOINT = MODELS / "piano_note_pedal.pth"
CHECKPOINT_URLS = [
    "https://zenodo.org/record/4034264/files/CRNN_note_F1%3D0.9677_pedal_F1%3D0.9186.pth?download=1",
    "https://zenodo.org/records/4034264/files/CRNN_note_F1=0.9677_pedal_F1=0.9186.pth?download=1",
]
CHECKPOINT_MIN_BYTES = 160_000_000

_lock = threading.Lock()
_separator = None
_transcriber = None
state = {"separator": "not loaded", "transcriber": "not loaded"}


def _threads():
    import torch

    torch.set_num_threads(max(1, os.cpu_count() or 1))


def _download_checkpoint():
    if CHECKPOINT.exists() and CHECKPOINT.stat().st_size >= CHECKPOINT_MIN_BYTES:
        return
    MODELS.mkdir(parents=True, exist_ok=True)
    tmp = CHECKPOINT.with_suffix(".part")
    last = None
    for url in CHECKPOINT_URLS:
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "musify/1.0"})
            with urllib.request.urlopen(req, timeout=60) as r, open(tmp, "wb") as f:
                while chunk := r.read(1 << 20):
                    f.write(chunk)
            if tmp.stat().st_size >= CHECKPOINT_MIN_BYTES:
                tmp.replace(CHECKPOINT)
                return
            last = RuntimeError(f"download from {url} was too small")
        except Exception as e:  # try the next address
            last = e
    raise RuntimeError(f"Could not download the piano transcription model: {last}")


def get_separator():
    """A loaded Demucs model (in eval mode) with .sources and .samplerate."""
    global _separator
    with _lock:
        if _separator is None:
            state["separator"] = "loading"
            try:
                os.environ.setdefault("TORCH_HOME", str(MODELS / "torch"))
                os.environ.setdefault("HF_HOME", str(MODELS / "hf"))
                _threads()
                if FAKE:
                    from demucs.htdemucs import HTDemucs

                    m = HTDemucs(sources=["drums", "bass", "other", "vocals", "guitar", "piano"])
                    m.eval()
                else:
                    from demucs.pretrained import get_model

                    m = get_model(SEPARATOR_NAME)
                    m.eval()
                _separator = m
                state["separator"] = "ready"
            except Exception as e:
                state["separator"] = f"failed: {e}"
                raise
        return _separator


def get_transcriber():
    global _transcriber
    with _lock:
        if _transcriber is None:
            state["transcriber"] = "loading"
            try:
                import torch
                from piano_transcription_inference import PianoTranscription

                _threads()
                if FAKE:
                    from piano_transcription_inference.models import Note_pedal

                    MODELS.mkdir(parents=True, exist_ok=True)
                    path = MODELS / "fake.pth"
                    if not path.exists():
                        m = Note_pedal(frames_per_second=100, classes_num=88)
                        torch.save({"model": {"note_model": m.note_model.state_dict(),
                                              "pedal_model": m.pedal_model.state_dict()}}, path)
                else:
                    _download_checkpoint()
                    path = CHECKPOINT
                _transcriber = PianoTranscription(device="cpu", checkpoint_path=str(path))
                state["transcriber"] = "ready"
            except Exception as e:
                state["transcriber"] = f"failed: {e}"
                raise
        return _transcriber


def preload():
    """Download and load both models ahead of the first job."""
    for fn in (get_transcriber, get_separator):
        try:
            fn()
        except Exception as e:
            print(f"model preload: {e}", flush=True)


def separate(wav: np.ndarray, on_progress=None) -> dict[str, np.ndarray]:
    """Split a stereo mix (2, n) float32 at 44.1 kHz into stems of the same shape."""
    import demucs.apply as dapply
    import torch

    model = get_separator()

    class _Bar:  # stands in for tqdm so the job can report real progress
        @staticmethod
        def tqdm(it, **_):
            items = list(it)
            for i, x in enumerate(items):
                yield x
                if on_progress:
                    on_progress((i + 1) / len(items))

    mix = torch.from_numpy(wav)
    ref = mix.mean(0)
    mean, std = ref.mean(), ref.std() + 1e-8
    mix = (mix - mean) / std
    real_tqdm = dapply.tqdm
    dapply.tqdm = _Bar
    try:
        with torch.no_grad():
            out = dapply.apply_model(model, mix[None], shifts=1, split=True, overlap=0.25,
                                     progress=True, device="cpu", num_workers=0)[0]
    finally:
        dapply.tqdm = real_tqdm
    out = out * std + mean
    stems = {name: out[i].numpy() for i, name in enumerate(model.sources)}
    for name in STEMS:  # a 4-stem model has no piano or guitar
        stems.setdefault(name, np.zeros_like(wav))
    return stems


def transcribe(audio16k: np.ndarray):
    """Mono 16 kHz audio -> (note events, pedal events), times in seconds."""
    result = get_transcriber().transcribe(audio16k, None)
    return result.get("est_note_events", []), result.get("est_pedal_events", [])
