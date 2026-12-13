#!/usr/bin/env bash
# Tells the admin when openradar stops answering /health, when its container restarted on its
# own (it ran out of heap twice a day for a week before anyone looked), and when it is back.
#
# From cron, next to autodeploy:
#   */5 * * * * RADAR_DIR=/opt/radar /usr/bin/env bash /opt/radar/scripts/health-watchdog.sh >> /var/log/radar-health.log 2>&1
#
# The message goes out through the app itself (`radar notify` inside the container), so it uses
# the bot token and the proxy the app already has and the script holds no secret. A container
# that cannot run it is reported as soon as it can again.
set -uo pipefail

RADAR_DIR="${RADAR_DIR:-/opt/radar}"
URL="${RADAR_HEALTH_URL:-http://127.0.0.1:8791/health}"
CONTAINER="${RADAR_CONTAINER:-radar_app}"
STATE="${RADAR_DIR}/.health-watchdog"
TRIES="${RADAR_HEALTH_TRIES:-3}"
REALERT_AFTER_SEC=$((6 * 3600))

now=$(date +%s)
stamp() { date -Is; }

# A deploy swaps the container, and its own script waits for /health: the seconds it is down are
# not an outage. The lock is the one autodeploy.sh holds from its start to its end.
if ! flock -n /tmp/radar-autodeploy.lock true 2>/dev/null; then
  echo "$(stamp) идёт деплой, /health не проверяется"
  exit 0
fi

# ── /health: a few tries, a short pause apart ────────────────────────────────
code=000
for _ in $(seq 1 "$TRIES"); do
  code=$(curl -s -m 10 -o /dev/null -w '%{http_code}' "$URL" || true)
  [ "$code" = "200" ] && break
  sleep 10
done

# ── restarts since the last look ─────────────────────────────────────────────
restarts=$(docker inspect -f '{{.RestartCount}}' "$CONTAINER" 2>/dev/null || echo "?")
known_restarts=$(cat "$STATE.restarts" 2>/dev/null || echo "")
if [ "$restarts" != "?" ] && [ -n "$known_restarts" ] && [ "$restarts" -gt "$known_restarts" ]; then
  oom=$(docker inspect -f '{{.State.OOMKilled}}' "$CONTAINER" 2>/dev/null || echo "?")
  note="⚠️ [openradar] Контейнер $CONTAINER перезапустился сам: +$((restarts - known_restarts)) за пять минут (всего $restarts), OOMKilled=$oom."
  if [ "$code" != "200" ]; then note="$note Сейчас /health отвечает $code."; fi
  docker exec "$CONTAINER" node dist/cli/index.js notify "$note" >/dev/null 2>&1 \
    || echo "$(stamp) $note (не удалось отправить)" >&2
  echo "$(stamp) $note"
fi
[ "$restarts" != "?" ] && echo "$restarts" > "$STATE.restarts"

# ── down and back ────────────────────────────────────────────────────────────
# How long the service was down, for the message: minutes, or less than a minute.
lasted() {
  local secs=$(( now - $(cat "$STATE" 2>/dev/null || echo "$now") ))
  if [ "$secs" -lt 60 ]; then echo "меньше минуты"; else echo "$(( secs / 60 )) мин"; fi
}

if [ "$code" = "200" ]; then
  if [ -f "$STATE" ]; then
    note="✅ [openradar] Снова отвечает на /health после $(lasted) простоя."
    docker exec "$CONTAINER" node dist/cli/index.js notify "$note" >/dev/null 2>&1 || true
    echo "$(stamp) $note"
    rm -f "$STATE" "$STATE.alerted"
  fi
  exit 0
fi

if [ ! -f "$STATE" ]; then
  echo "$now" > "$STATE"
  echo "$now" > "$STATE.alerted"
elif [ $((now - $(cat "$STATE.alerted" 2>/dev/null || echo 0))) -lt "$REALERT_AFTER_SEC" ]; then
  echo "$(stamp) /health отвечает $code (напоминание через шесть часов)"
  exit 1
else
  echo "$now" > "$STATE.alerted"
fi

note="🔴 [openradar] /health не отвечает (HTTP $code) уже $(lasted)."
status=$(docker inspect -f '{{.State.Status}}' "$CONTAINER" 2>/dev/null || echo "нет контейнера")
note="$note Контейнер: $status."
docker exec "$CONTAINER" node dist/cli/index.js notify "$note" >/dev/null 2>&1 \
  || echo "$(stamp) $note (не удалось отправить: контейнер не запускает команду)" >&2
echo "$(stamp) $note"
exit 1
