#!/bin/sh
# Lightweight 60s sampling loop managed by procd (eliminates crond log spam).
SLEEP_PID=""

trap '
  [ -n "$SLEEP_PID" ] && kill "$SLEEP_PID" 2>/dev/null
  exit 0
' TERM INT

while :; do
  /usr/libexec/solstice-traffic/collect.uc >/dev/null 2>&1 || true
  sleep 60 &
  SLEEP_PID=$!
  wait "$SLEEP_PID" 2>/dev/null || true
  SLEEP_PID=""
done
