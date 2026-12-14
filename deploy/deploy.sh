#!/usr/bin/env bash
# Runs on the server as the deploy user, from freshly uploaded code in ~/musify/release.new.
# Builds the new image while the current one keeps serving, then swaps it in. If the new one does not come up
# healthy, the previous image is started again. Nothing belonging to NewSiteFor is touched.
set -euo pipefail

ROOT="$HOME/musify"
NEW="$ROOT/release.new"
LIVE="$ROOT/app"
trap 'rm -rf "$NEW"' EXIT
cd "$NEW"

free_gb() { df -BG --output=avail / | tail -1 | tr -dc '0-9'; }
if [ "$(free_gb)" -lt 10 ]; then
  echo "Only $(free_gb)G free on the main disk: clearing unused build cache first."
  docker builder prune -af >/dev/null 2>&1 || true
  docker image prune -f >/dev/null 2>&1 || true
fi
if [ "$(free_gb)" -lt 7 ]; then
  echo "Only $(free_gb)G free on the main disk. Not building, so the sites on this server are not put at risk."
  exit 1
fi

NET="${MUSIFY_NETWORK:-resite-pro_default}"
docker network inspect "$NET" >/dev/null 2>&1 || { echo "The network $NET does not exist on this server."; exit 1; }
DATA_DIR="${MUSIFY_DATA_DIR:-/mnt/sites-more/_musify}"
mountpoint -q "$(dirname "$DATA_DIR")" || echo "Note: $(dirname "$DATA_DIR") is not a separate disk; data will be on the main disk."

echo "== Build (the running version keeps serving) =="
docker build -t musify:candidate .

echo "== Swap it in =="
docker image inspect musify:latest >/dev/null 2>&1 && docker tag musify:latest musify:previous || true
docker tag musify:candidate musify:latest
rm -rf "$LIVE.old"; [ ! -d "$LIVE" ] || mv "$LIVE" "$LIVE.old"
trap - EXIT
mv "$NEW" "$LIVE"
cd "$LIVE"

healthy() {
  for _ in $(seq 1 40); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' musify-musify-1 2>/dev/null)" = healthy ] && return 0
    sleep 5
  done
  return 1
}

docker compose up -d --no-build --remove-orphans
if healthy; then
  echo "Musify is up."
  docker compose ps
  docker builder prune -af >/dev/null 2>&1 || true
  docker image prune -f >/dev/null 2>&1 || true
  df -h / | tail -1
  exit 0
fi

echo "== The new version did not come up healthy =="
docker compose logs --tail 60 || true
if docker image inspect musify:previous >/dev/null 2>&1; then
  echo "== Going back to the previous version =="
  docker tag musify:previous musify:latest
  docker compose up -d --no-build
fi
exit 1
