#!/usr/bin/env bash
# Chores on the piano server: status | stats | numbers | logs | restart | site <domain>
set -euo pipefail
cd /srv/piano
case "${1:-status}" in
  status)
    docker compose ps
    curl -s --max-time 10 http://127.0.0.1:8000/api/health; echo
    free -h | sed -n 1,3p; df -h / | tail -1; uptime ;;
  stats)
    curl -s "http://127.0.0.1:8000/api/stats?key=$(cat /var/lib/piano/stats-key)"; echo
    echo "jobs: $(ls /var/lib/piano/jobs | wc -l)" ;;
  numbers)
    SITE=$(cat /etc/piano.site 2>/dev/null || true)
    echo "Private numbers: https://${SITE:-<address>}/api/stats?key=$(cat /var/lib/piano/stats-key)" ;;
  logs) docker compose logs --tail 80 ;;
  restart) docker compose restart ;;
  site)
    echo "$2" | grep -Eq '^[a-z0-9.-]{4,80}$' || { echo "Give a domain."; exit 2; }
    echo "$2" > /etc/piano.site
    sed -i "1s/.*/$2 {/" /etc/caddy/Caddyfile && systemctl reload caddy && echo "Now serving https://$2" ;;
  *) echo "status | stats | numbers | logs | restart | site <domain>"; exit 2 ;;
esac
