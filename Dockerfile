# One image: the web app is built to plain files, then served by the Python API.
FROM node:22-alpine AS web
WORKDIR /web
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY app ./app
COPY components ./components
COPY lib ./lib
COPY public ./public
COPY next.config.js postcss.config.js tailwind.config.js ./
ARG BASE=
ENV NEXT_PUBLIC_BASE=$BASE NEXT_PUBLIC_PIANO_BASE=$BASE/salamander/ NEXT_TELEMETRY_DISABLED=1
RUN npm run build
# The sampled piano for "Synth piano", served from our own address so playback does not depend on another site.
RUN mkdir -p out/salamander && cd out/salamander && \
    for n in A0 C1 Ds1 Fs1 A1 C2 Ds2 Fs2 A2 C3 Ds3 Fs3 A3 C4 Ds4 Fs4 A4 C5 Ds5 Fs5 A5 C6 Ds6 Fs6 A6 C7 Ds7 Fs7 A7 C8; do \
      wget -q -T 30 -t 3 "https://tonejs.github.io/audio/salamander/$n.mp3" || exit 1; \
    done

FROM python:3.11-slim
WORKDIR /srv
ENV PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1 PYTHONUNBUFFERED=1
RUN pip install torch==2.5.1 torchaudio==2.5.1 --index-url https://download.pytorch.org/whl/cpu
COPY api/requirements.txt ./
RUN pip install -r requirements.txt
# Fail the build here, not on the first upload, if the bundled ffmpeg cannot write MP3 or H.264.
RUN python -c "import imageio_ffmpeg,subprocess as s;e=imageio_ffmpeg.get_ffmpeg_exe();o=s.run([e,'-hide_banner','-encoders'],capture_output=True,text=True).stdout;assert 'libmp3lame' in o and 'libx264' in o;print(e)" \
 && python -c "import demucs.apply, demucs.pretrained, piano_transcription_inference, librosa, music21, pretty_midi; print('imports ok')"
COPY api ./api
COPY --from=web /web/out ./web
ARG BASE=
ENV MUSIFY_BASE=$BASE MUSIFY_DATA=/data MUSIFY_WEB=/srv/web
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
  CMD python -c "import os,urllib.request;urllib.request.urlopen('http://127.0.0.1:8000'+os.environ['MUSIFY_BASE']+'/api/health',timeout=5)"
CMD ["uvicorn", "main:app", "--app-dir", "/srv/api", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "*"]
