#!/usr/bin/env bash
# Sets up, or updates, the piano lesson app on its own server. Run as root from an uploaded release
# (/root/piano-release). Safe to run again: each step checks what is already there.
# With --key-on-input the Stripe key is read from standard input, so it never appears in a command line or a log.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
REL=/root/piano-release
APP=/srv/piano
ENVF=/etc/piano.env

KEY=""
if [ "${1:-}" = "--key-on-input" ]; then read -r KEY || true; fi

echo "== Packages =="
if ! command -v docker >/dev/null || ! command -v caddy >/dev/null; then
  apt-get update -qq
  apt-get install -y -qq docker.io docker-compose-v2 caddy rsync >/dev/null
fi
if [ ! -f /swapfile ]; then   # room to spare while a long song is processed
  fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
ufw allow 80/tcp >/dev/null 2>&1 || true
ufw allow 443/tcp >/dev/null 2>&1 || true

echo "== Settings =="
touch "$ENVF"; chmod 600 "$ENVF"
if [ -n "$KEY" ]; then
  grep -v '^STRIPE_SECRET_KEY=' "$ENVF" > "$ENVF.new" || true
  echo "STRIPE_SECRET_KEY=$KEY" >> "$ENVF.new"
  mv "$ENVF.new" "$ENVF"; chmod 600 "$ENVF"
fi
IP=$(curl -4 -s --max-time 10 https://ifconfig.me || hostname -I | awk '{print $1}')
# The names this server answers to: the domain (once its DNS points here) and always the address-based name.
DOMAIN=$(cat "$REL/deploy/domain" 2>/dev/null | tr -d ' \n' || true)
SITE="${IP//./-}.sslip.io"
NAMES="$SITE"
if [ -n "$DOMAIN" ] && [ "$(getent ahostsv4 "$DOMAIN" | awk 'NR==1{print $1}')" = "$IP" ]; then
  NAMES="$DOMAIN, www.$DOMAIN, $SITE"; SITE="$DOMAIN"
elif [ -n "$DOMAIN" ]; then
  echo "Note: $DOMAIN does not point at $IP yet. Serving the address-based name for now; run deploy again later."
fi
echo "Address: https://$SITE"

echo "== Code =="
mkdir -p "$APP" /var/lib/piano
rsync -a --delete "$REL/" "$APP/"
cd "$APP"

echo "== Build (the running version keeps serving) =="
docker build -q -t piano:candidate . >/dev/null
docker image inspect piano:latest >/dev/null 2>&1 && docker tag piano:latest piano:previous || true
docker tag piano:candidate piano:latest
docker compose up -d --no-build --remove-orphans

healthy() {
  for _ in $(seq 1 40); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' piano-web-1 2>/dev/null)" = healthy ] && return 0
    sleep 5
  done
  return 1
}
if ! healthy; then
  echo "== The new version did not come up healthy =="
  docker compose logs --tail 60 || true
  if docker image inspect piano:previous >/dev/null 2>&1; then
    docker tag piano:previous piano:latest && docker compose up -d --no-build && echo "The previous version is running again."
  fi
  exit 1
fi

echo "== Web server =="
cat > /etc/caddy/Caddyfile <<CADDY
$NAMES {
	encode zstd gzip
	request_body {
		max_size 210MB
	}
	reverse_proxy 127.0.0.1:8000
}
CADDY
systemctl enable -q caddy
systemctl reload caddy 2>/dev/null || systemctl restart caddy

docker image prune -f >/dev/null 2>&1 || true
docker builder prune -af >/dev/null 2>&1 || true
echo "The piano app is live at https://$SITE"
curl -s --max-time 10 http://127.0.0.1:8000/api/health; echo
df -h / | tail -1
