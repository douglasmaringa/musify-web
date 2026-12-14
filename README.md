# Musify — Song to Score

Upload any song or video (or pick one from the Library) and get:

- **Isolated tracks**: piano, vocals, drums, bass, guitar, other, and the song without piano
- **Falling keys** and a piano roll, in time with the original audio, the video, or any isolated track
- **Sheet music** drawn on the server (MusicXML, print / save as PDF), with the bar being played highlighted
- **Easy mode**: a reduction to melody and simple bass, as sheet music and falling keys
- **Practice tools**: speed without pitch change, section loop, metronome on the song's beat, hand toggles,
  note names, live chords, full screen, share link
- **MIDI** of the piano part, plus key, tempo, time signature and a chord chart

## How it works

| Stage | What runs |
| --- | --- |
| Read the file | ffmpeg: any audio or video format, up to 200 MB and 12 minutes |
| Isolate the piano | Demucs `htdemucs_6s` (six stems) |
| Notes | ByteDance piano transcription model (notes, velocity, pedal) |
| Notation | beat tracking (librosa), meter and key detection, music21 for the score |

If a recording is already solo piano, the notes are taken from the original, which is cleaner than a separated track.

## Layout

- `api/` — Python. `main.py` the web process (API and the built app), `worker.py` the separate process that runs
  jobs, `store.py` jobs on disk, `pipeline.py` one job start to finish, `models.py` the two models,
  `notation.py` notes to score, `engrave.py` score to SVG pages, plus `selftest.py`, `bench.py`, `diag.py`,
  `renotate.py` for checking and tuning on the server.
- `app/`, `components/`, `lib/` — the web app (Next.js, built to static files and served by the API).
- `Dockerfile`, `docker-compose.yml`, `deploy/` — one container, deployed beside another stack on the same server.

## Run locally

```
python -m venv venv && source venv/bin/activate
pip install torch torchaudio && pip install -r api/requirements.txt
MUSIFY_DEV_CORS=1 MUSIFY_INLINE_WORKER=1 uvicorn main:app --app-dir api --port 8000        # API at http://localhost:8000/musify/api
echo 'NEXT_PUBLIC_API=http://localhost:8000/musify/api' > .env.local
npm install && npm run dev                                           # app at http://localhost:3000
```

The first job downloads the two models (about 250 MB) into `data/models`.

## Library

Audio files placed in `<data>/library/` are processed once and offered to every visitor. They are not part of this
repository. Uploaded jobs are removed after 14 days or when storage passes 6 GB; library songs are kept.

## Limits worth knowing

- Isolation and transcription are model estimates. Solo piano comes out very close; piano under vocals and a band
  comes out as a good draft with some wrong or missing notes.
- The score simplifies rhythm for reading (sixteenth-note grid, one rhythmic line per hand).
- One job runs at a time; others wait in line.
