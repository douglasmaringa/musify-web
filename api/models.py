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


def _split(workers: int):
    """Threads per parallel worker so that workers x threads fills the machine."""
    import torch

    cores = max(1, os.cpu_count() or 1)
    torch.set_num_threads(max(1, cores // max(1, workers)))


SEP_WORKERS = int(os.environ.get("MUSIFY_SEP_WORKERS", "0"))
# Measured on the 8-core server (api/bench.py, 60 s of audio): one window per lane on 8 lanes took 14.5 s,
# against 22 s for the library's own one-at-a-time loop. Separation was fastest on a single shared pool.
TX_WORKERS = int(os.environ.get("MUSIFY_TX_WORKERS", str(min(8, os.cpu_count() or 1))))
TX_BATCH = int(os.environ.get("MUSIFY_TX_BATCH", "1"))


def separate(wav: np.ndarray, on_progress=None, workers: int | None = None) -> dict[str, np.ndarray]:
    """Split a stereo mix (2, n) float32 at 44.1 kHz into stems of the same shape.

    `workers` > 0 processes that many chunks of the song at once, each on its share of the cores.
    """
    import demucs.apply as dapply
    import torch

    model = get_separator()
    workers = SEP_WORKERS if workers is None else workers
    _split(workers)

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
                                     progress=True, device="cpu", num_workers=workers)[0]
    finally:
        dapply.tqdm = real_tqdm
        _threads()
    out = out * std + mean
    stems = {name: out[i].numpy() for i, name in enumerate(model.sources)}
    for name in STEMS:  # a 4-stem model has no piano or guitar
        stems.setdefault(name, np.zeros_like(wav))
    return stems


def transcribe(audio16k: np.ndarray, on_progress=None, workers: int | None = None, batch_size: int | None = None,
               want_frames: bool = False):
    """Mono 16 kHz audio -> (note events, pedal events), times in seconds.

    The library's own loop feeds the model one 10-second window at a time on one pool of threads. Here the windows
    go through in batches, on `workers` parallel lanes that share the cores, and the job hears how far along it is.
    """
    from concurrent.futures import ThreadPoolExecutor

    import torch
    from piano_transcription_inference.utilities import RegressionPostProcessor

    t = get_transcriber()
    workers = max(1, TX_WORKERS if workers is None else workers)
    batch_size = max(1, TX_BATCH if batch_size is None else batch_size)
    n = len(audio16k)
    pad = int(np.ceil(n / t.segment_samples)) * t.segment_samples - n
    audio = np.concatenate((audio16k.astype(np.float32), np.zeros(pad, dtype=np.float32)))[None, :]
    segments = t.enframe(audio, t.segment_samples)
    starts = list(range(0, len(segments), batch_size))
    done = [0]
    t.model.eval()
    _split(workers)

    def one(i):
        with torch.inference_mode():
            batch = t.model(torch.from_numpy(segments[i:i + batch_size]).float())
        res = {k: v.cpu().numpy() for k, v in batch.items()}
        done[0] += 1
        if on_progress:
            on_progress(done[0] / len(starts))
        return res

    try:
        if workers == 1:
            parts = [one(i) for i in starts]
        else:
            with ThreadPoolExecutor(max_workers=workers) as pool:
                parts = list(pool.map(one, starts))  # results come back in order
    finally:
        _threads()
    frames = int(n / 16000 * t.frames_per_second) + 1
    output = {k: t.deframe(np.concatenate([p[k] for p in parts], axis=0))[:frames] for k in parts[0]}
    post = RegressionPostProcessor(t.frames_per_second, classes_num=t.classes_num,
                                   onset_threshold=t.onset_threshold, offset_threshold=t.offset_threshod,
                                   frame_threshold=t.frame_threshold, pedal_offset_threshold=t.pedal_offset_threshold)
    notes, pedals = post.output_dict_to_midi_events(output)
    if want_frames:  # how strongly each of the 88 keys sounds, 100 times a second
        return notes or [], pedals or [], output["frame_output"].astype(np.float16)
    return notes or [], pedals or []
