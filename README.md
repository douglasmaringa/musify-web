# Musify Web — Piano to Score (local)

Next.js + Tailwind front end for the local Python transcription API.

## 1. Start the Python API first
```
cd ~/Desktop/musify-midi
source venv/bin/activate
uvicorn api:app --port 8000
```
Live at http://localhost:8000

## 2. Run this app
```
npm install
npm run dev
```
Open http://localhost:3000

## Build for production (optional)
```
npm run build
npm start
```

## Pointing at a remote API later (e.g. your VPS)
Edit `.env.local`:
```
NEXT_PUBLIC_API=https://your-api-domain
```
Then rebuild. Note: if this app is served over https, the API must also be https
(browsers block https -> http "mixed content").

## What it does
Drop a piano audio file -> sent to the API -> transcribed locally ->
MIDI playback + piano roll + auto sheet music + chords/key, all detected automatically.
