#!/usr/bin/env bash
set -euo pipefail

GE_HOME="${GE_HOME:-$HOME/galaxy/ge-home}"
GE_PORT="${GE_PORT:-3774}"
GE_ENDPOINT_URL="${GE_ENDPOINT_URL:-http://127.0.0.1:${GE_PORT}/.well-known/t3/environment}"
GE_HEARTBEAT_FILE="${GE_HEARTBEAT_FILE:-$HOME/galaxy/ge-heartbeat.json}"
GE_HEARTBEAT_LOG="${GE_HEARTBEAT_LOG:-$HOME/galaxy/ge-heartbeat.log}"
GE_HEARTBEAT_INTERVAL_SECS="${GE_HEARTBEAT_INTERVAL_SECS:-10}"

mkdir -p "$(dirname "$GE_HEARTBEAT_FILE")" "$(dirname "$GE_HEARTBEAT_LOG")"

log() {
  printf '%s [ge-heartbeat] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >> "$GE_HEARTBEAT_LOG"
}

expected_env_id() {
  local id_file="$GE_HOME/environment-id"
  if [[ -f "$id_file" ]]; then
    tr -d '[:space:]' < "$id_file"
  fi
}

read_prev_field() {
  local field="$1"
  if [[ ! -f "$GE_HEARTBEAT_FILE" ]]; then
    return 0
  fi
  sed -n "s/.*\"${field}\"[[:space:]]*:[[:space:]]*\([0-9a-zA-Z_-]*\).*/\1/p" "$GE_HEARTBEAT_FILE" | head -n 1 || true
}

probe_online() {
  local body
  body="$(curl -fsS --max-time 2 "$GE_ENDPOINT_URL" 2>/dev/null)" || return 1
  local expected
  expected="$(expected_env_id)"
  if [[ -n "$expected" ]]; then
    [[ "$body" == *"$expected"* ]]
  else
    [[ "$body" == *"environmentId"* ]]
  fi
}

tick() {
  local now prev_online prev_last_online env_id tmp_file
  now="$(date +%s)"
  prev_online="$(read_prev_field "online")"
  prev_last_online="$(read_prev_field "last_online_at")"
  [[ -z "$prev_last_online" ]] && prev_last_online=0
  env_id="$(expected_env_id)"
  tmp_file="${GE_HEARTBEAT_FILE}.tmp.$$"

  if probe_online; then
    printf '{"at":%s,"last_online_at":%s,"worker":{"online":true,"environmentId":"%s","port":%s}}\n' \
      "$now" "$now" "$env_id" "$GE_PORT" > "$tmp_file"
    mv -f "$tmp_file" "$GE_HEARTBEAT_FILE"
    if [[ "$prev_online" != "true" ]]; then
      log "transition: offline -> online (at=${now}, environmentId=${env_id:-unknown})"
    fi
  else
    printf '{"at":0,"last_online_at":%s,"worker":{"online":false,"environmentId":"%s","port":%s}}\n' \
      "$prev_last_online" "$env_id" "$GE_PORT" > "$tmp_file"
    mv -f "$tmp_file" "$GE_HEARTBEAT_FILE"
    if [[ "$prev_online" != "false" ]]; then
      log "transition: online -> offline (at=0, last_online_at=${prev_last_online}, environmentId=${env_id:-unknown})"
    fi
  fi
}

if [[ "${1:-}" == "--once" ]]; then
  tick
  exit 0
fi

trap 'exit 0' TERM INT
while true; do
  tick
  sleep "$GE_HEARTBEAT_INTERVAL_SECS" &
  wait "$!" || true
done
