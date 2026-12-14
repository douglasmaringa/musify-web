#!/usr/bin/env bash
# Chores on the server: status | jobs | logs | selftest | bench | library | redo | restart | stop
set -euo pipefail
cd "$HOME/musify/app"
case "${1:-status}" in
  status)
    docker compose ps
    docker stats --no-stream --format 'table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}' musify-musify-1 musify-worker-1 || true
    docker exec musify-musify-1 python -c "import os,urllib.request;print(urllib.request.urlopen('http://127.0.0.1:8000'+os.environ['MUSIFY_BASE']+'/api/health',timeout=5).read().decode())" || true
    docker exec musify-musify-1 sh -c 'du -sh /data/models /data/jobs 2>/dev/null; ls /data/jobs 2>/dev/null | wc -l' || true
    echo "== Disk =="; df -h / /mnt/sites-more 2>/dev/null | sed 1d
    echo "== Memory =="; free -m | sed -n '1,2p'; nproc
    ;;
  logs)     docker compose logs --tail "${2:-150}" ;;
  selftest) docker exec musify-musify-1 python /srv/api/selftest.py ;;
  library)
    # Audio files arrive as a tar on input; they go into the library folder and are queued for processing.
    docker exec -i musify-musify-1 sh -c 'mkdir -p /data/library && tar -x -C /data/library && ls -la /data/library'
    docker exec musify-musify-1 python -c "import os,urllib.request;print(urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:8000'+os.environ['MUSIFY_BASE']+'/api/library/rescan',method='POST'),timeout=60).read().decode())"
    ;;
  redo)
    # Process library songs again (after the pipeline has changed): all of them, or "redo teddy" for one.
    echo "${2:-}" | grep -Eq '^[a-z0-9]{0,20}$' || { echo "Give part of a file name, or nothing."; exit 2; }
    docker exec -e ONLY="${2:-}" musify-musify-1 python -c "import os,urllib.request;print(urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:8000'+os.environ['MUSIFY_BASE']+'/api/library/rescan?redo=1&only='+os.environ['ONLY'],method='POST'),timeout=60).read().decode())"
    ;;
  jobs)
    docker exec musify-musify-1 python -c "
import json,glob
for f in sorted(glob.glob('/data/jobs/*/job.json')):
    j=json.load(open(f)); print({k:j.get(k) for k in ('title','status','progress','error','library','duration','note_count','key','tempo','time_signature','piano_share','kind','notes_rescued','has_video','easy_count','stems','warning','seconds_taken')})"
    ;;
  bench)
    # Times the models with the processing paused, so the numbers are clean. Processing resumes afterwards.
    docker pause musify-worker-1 >/dev/null || true
    trap 'docker unpause musify-worker-1 >/dev/null || true' EXIT
    docker run --rm -v "${MUSIFY_DATA_DIR:-/mnt/sites-more/_musify}:/data" musify:latest python /srv/api/bench.py "${2:-60}"
    ;;
  diag)
    # Where are a library song's notes best read from? "diag dandelions" (first 90 seconds).
    echo "${2:-}" | grep -Eq '^[a-z0-9]{2,20}$' || { echo "Give part of a file name."; exit 2; }
    docker exec musify-worker-1 python /srv/api/diag.py "$2" 30 120
    ;;
  renotate) docker exec musify-worker-1 python /srv/api/renotate.py "${2:-library}" ;;
  restart)  docker compose restart ;;
  stop)     docker compose stop ;;
  *) echo "Unknown action"; exit 2 ;;
esac
