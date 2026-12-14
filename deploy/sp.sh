#!/bin/sh
# Syncplay on/off helper, installed on the server as /usr/local/bin/sp
#
#   sp start     start everything (Syncplay server + web bridge + EXTRA_CONTAINERS)
#   sp stop      stop everything
#   sp           status
#   sp restart   restart everything
#   sp logs      last log lines of the Syncplay server and the web bridge
#
# Optional config: /etc/default/sp
#   EXTRA_CONTAINERS="teamspeak"            # other containers to start/stop together
#   WEB_URL="https://example.com/"          # shown in status
#   SYNCPLAY_CONTAINER=syncplay  BRIDGE_CONTAINER=syncplay-web-bridge
set -e

[ -r /etc/default/sp ] && . /etc/default/sp
SYNCPLAY_CONTAINER="${SYNCPLAY_CONTAINER:-syncplay}"
BRIDGE_CONTAINER="${BRIDGE_CONTAINER:-syncplay-web-bridge}"
ALL="$SYNCPLAY_CONTAINER $BRIDGE_CONTAINER ${EXTRA_CONTAINERS:-}"

label() {
  case "$1" in
    "$SYNCPLAY_CONTAINER") echo "Syncplay-сервер" ;;
    "$BRIDGE_CONTAINER") echo "веб-доступ" ;;
    *) echo "$1" ;;
  esac
}

status() {
  for c in $ALL; do
    s=$(docker inspect -f '{{.State.Status}}' "$c" 2>/dev/null || echo "нет контейнера")
    if [ "$s" = "running" ]; then printf '  ✅ %-16s включен\n' "$(label "$c")"
    else printf '  ⛔ %-16s %s\n' "$(label "$c")" "$( [ "$s" = exited ] && echo выключен || echo "$s")"; fi
  done
  [ -n "${WEB_URL:-}" ] && echo "  $WEB_URL"
  return 0
}

case "${1:-status}" in
  start|on)    docker start $ALL >/dev/null; status ;;
  stop|off)    docker stop $ALL >/dev/null; status ;;
  restart)     docker restart $ALL >/dev/null; status ;;
  logs)        for c in $SYNCPLAY_CONTAINER $BRIDGE_CONTAINER; do echo "== $(label "$c")"; docker logs --tail 30 "$c" 2>&1; done ;;
  status)      status ;;
  *) echo "usage: sp [start|stop|status|restart|logs]"; exit 2 ;;
esac
