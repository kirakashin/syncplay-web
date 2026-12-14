#!/usr/bin/env bash
# Deploys Syncplay Web to a server that already runs a Syncplay server in Docker:
# static files, WS bridge container, nginx site (+ Let's Encrypt), `sp` helper.
#
# Settings come from deploy/local.env (not committed, see deploy/local.env.example) or the environment:
#   HOST=user@server   DOMAIN=your.domain   EXTRA_CONTAINERS="teamspeak"  (optional, for `sp start/stop`)
#
#   bash deploy/deploy.sh                 # update
#   FIRST_TIME=1 bash deploy/deploy.sh    # first time: issues the certificate
#   SKIP_BRIDGE=1 / FORCE_BRIDGE=1        # don't touch / force-recreate the bridge container
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[ -f "$ROOT/deploy/local.env" ] && . "$ROOT/deploy/local.env"
: "${HOST:?set HOST=user@server (deploy/local.env)}"
: "${DOMAIN:?set DOMAIN=your.domain (deploy/local.env)}"
EXTRA_CONTAINERS="${EXTRA_CONTAINERS:-}"

echo "== build web"
(cd "$ROOT/web" && npm run build)

echo "== upload"
ssh "$HOST" "mkdir -p ~/syncplay-web/bridge ~/syncplay-web/www"
tar -C "$ROOT/web/dist" -czf - . | ssh "$HOST" "rm -rf ~/syncplay-web/www/* && tar -C ~/syncplay-web/www -xzf -"
tar -C "$ROOT/bridge" -czf - server.js package.json package-lock.json Dockerfile | ssh "$HOST" "tar -C ~/syncplay-web/bridge -xzf -"
sed "s/__DOMAIN__/$DOMAIN/g" "$ROOT/deploy/nginx-syncplay-web.conf" | ssh "$HOST" "cat > ~/syncplay-web/nginx.conf"

echo "== bridge container"
# Recreating the container drops every browser viewer for a moment, so only do it when the bridge changed.
SRC_HASH=$(cat "$ROOT/bridge/server.js" "$ROOT/bridge/package-lock.json" "$ROOT/bridge/Dockerfile" | sha256sum | cut -c1-16)
CUR_HASH=$(ssh "$HOST" "docker inspect -f '{{index .Config.Labels \"src\"}}' syncplay-web-bridge 2>/dev/null || true")
if [ "${SKIP_BRIDGE:-0}" = "1" ]; then
  echo "bridge skipped (SKIP_BRIDGE=1)"
elif [ "$SRC_HASH" != "$CUR_HASH" ] || [ "${FORCE_BRIDGE:-0}" = "1" ]; then
  ssh "$HOST" "cd ~/syncplay-web/bridge && docker build -q -t syncplay-web-bridge . && \
    (docker rm -f syncplay-web-bridge >/dev/null 2>&1 || true) && \
    docker run -d --name syncplay-web-bridge --restart unless-stopped --network host --label src=$SRC_HASH \
      -e LISTEN_HOST=127.0.0.1 -e LISTEN_PORT=8998 -e SYNCPLAY_HOST=127.0.0.1 -e SYNCPLAY_PORT=8999 \
      syncplay-web-bridge"
else
  echo "bridge unchanged, container kept running"
fi

echo "== sp helper"
ssh "$HOST" "sudo tee /usr/local/bin/sp >/dev/null && sudo chmod +x /usr/local/bin/sp" < "$ROOT/deploy/sp.sh"
printf 'EXTRA_CONTAINERS="%s"
WEB_URL="https://%s/"
' "$EXTRA_CONTAINERS" "$DOMAIN" | ssh "$HOST" "sudo tee /etc/default/sp >/dev/null"

echo "== static + nginx"
ssh "$HOST" "sudo mkdir -p /var/www/syncplay-web /var/www/letsencrypt && \
  sudo rsync -a --delete ~/syncplay-web/www/ /var/www/syncplay-web/ && \
  sudo chown -R www-data:www-data /var/www/syncplay-web"

if [ "${FIRST_TIME:-0}" = "1" ]; then
  # temporary http-only site for the ACME challenge
  ssh "$HOST" "printf 'server { listen 80; server_name $DOMAIN; location /.well-known/acme-challenge/ { root /var/www/letsencrypt; } location / { return 404; } }\n' | sudo tee /etc/nginx/sites-available/syncplay-web >/dev/null && \
    sudo ln -sf /etc/nginx/sites-available/syncplay-web /etc/nginx/sites-enabled/syncplay-web && \
    sudo nginx -t && sudo systemctl reload nginx && \
    sudo certbot certonly --webroot -w /var/www/letsencrypt -d $DOMAIN --non-interactive --agree-tos --register-unsafely-without-email"
fi

ssh "$HOST" "sudo cp ~/syncplay-web/nginx.conf /etc/nginx/sites-available/syncplay-web && \
  sudo ln -sf /etc/nginx/sites-available/syncplay-web /etc/nginx/sites-enabled/syncplay-web && \
  sudo nginx -t && sudo systemctl reload nginx"

echo "== done: https://$DOMAIN/"
