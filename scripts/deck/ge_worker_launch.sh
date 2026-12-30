#!/usr/bin/env bash
set -euo pipefail

GE_HOME="${GE_HOME:-$HOME/galaxy/ge-home}"
GE_PORT="${GE_PORT:-3774}"
GE_ENDPOINT_URL="${GE_ENDPOINT_URL:-http://127.0.0.1:${GE_PORT}/.well-known/t3/environment}"
GE_GAME_ID="${GE_GAME_ID:-3687743182}"
GE_APPIMAGE="${GE_APPIMAGE:-$HOME/galaxy/bin/SwarmGalaxy.AppImage}"
GE_STEAM_BIN="${GE_STEAM_BIN:-steam}"
GE_STEAM_PID_FILE="${GE_STEAM_PID_FILE:-$HOME/.steam/steam.pid}"
GE_STEAM_PIPE="${GE_STEAM_PIPE:-$HOME/.steam/steam.pipe}"
GE_LOG_FILE="${GE_LOG_FILE:-$HOME/galaxy/ge-worker-launch.log}"
GE_DESKTOP_DIRECT_FALLBACK_SECS="${GE_DESKTOP_DIRECT_FALLBACK_SECS:-15}"
GE_STARTUP_TIMEOUT_SECS="${GE_STARTUP_TIMEOUT_SECS:-90}"
GE_PROBE_INTERVAL_SECS="${GE_PROBE_INTERVAL_SECS:-5}"

mkdir -p "$(dirname "$GE_LOG_FILE")"

log() {
  printf '%s [ge-worker] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >> "$GE_LOG_FILE"
}

# Clean exit 0 on SIGTERM/SIGINT so Game Mode <-> Desktop Mode session switches do not trigger failure restarts.
trap 'log "received stop signal (mode switch or session end); exiting cleanly"; exit 0' TERM INT

expected_env_id() {
  local id_file="$GE_HOME/environment-id"
  if [[ -f "$id_file" ]]; then
    tr -d '[:space:]' < "$id_file"
  fi
}

endpoint_healthy() {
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

is_game_mode() {
  if [[ "${GE_FORCE_MODE:-}" == "gamemode" ]]; then
    return 0
  fi
  if [[ "${GE_FORCE_MODE:-}" == "desktop" ]]; then
    return 1
  fi
  if [[ -n "${GAMESCOPE_WAYLAND_DISPLAY:-}" ]]; then
    return 0
  fi
  if [[ "${XDG_CURRENT_DESKTOP:-}" =~ [Gg][Aa][Mm][Ee][Ss][Cc][Oo][Pp][Ee] ]]; then
    return 0
  fi
  if command -v systemctl >/dev/null 2>&1 && systemctl --user is-active --quiet gamescope-session.target 2>/dev/null; then
    return 0
  fi
  return 1
}

steam_pid() {
  if [[ -f "$GE_STEAM_PID_FILE" ]]; then
    local pid
    pid="$(tr -d '[:space:]' < "$GE_STEAM_PID_FILE")"
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      printf '%s\n' "$pid"
      return 0
    fi
  fi
  return 1
}

steam_ready() {
  steam_pid >/dev/null 2>&1 && [[ -e "$GE_STEAM_PIPE" ]]
}

launch_via_steam_tile() {
  local pid=""
  pid="$(steam_pid || true)"
  local steam_display="${DISPLAY:-}"
  local steam_xauth="${XAUTHORITY:-}"
  if [[ -n "$pid" && -r "/proc/$pid/environ" ]]; then
    local proc_display proc_xauth
    proc_display="$(tr '\0' '\n' < "/proc/$pid/environ" | sed -n 's/^DISPLAY=//p' | head -n 1 || true)"
    proc_xauth="$(tr '\0' '\n' < "/proc/$pid/environ" | sed -n 's/^XAUTHORITY=//p' | head -n 1 || true)"
    [[ -n "$proc_display" ]] && steam_display="$proc_display"
    [[ -n "$proc_xauth" ]] && steam_xauth="$proc_xauth"
  fi
  log "launching Steam tile steam://rungameid/$GE_GAME_ID (DISPLAY=${steam_display:-unset})"
  DISPLAY="$steam_display" XAUTHORITY="$steam_xauth" "$GE_STEAM_BIN" "steam://rungameid/$GE_GAME_ID" >/dev/null 2>&1 &
}

launch_direct_appimage() {
  if [[ ! -x "$GE_APPIMAGE" ]]; then
    log "direct AppImage fallback unavailable: $GE_APPIMAGE is not executable"
    return 1
  fi
  log "launching AppImage directly in Desktop Mode: $GE_APPIMAGE --no-sandbox"
  T3CODE_HOME="$GE_HOME" T3CODE_PORT="$GE_PORT" "$GE_APPIMAGE" --no-sandbox >/dev/null 2>&1 &
}

wait_for_health() {
  local deadline=$((SECONDS + GE_STARTUP_TIMEOUT_SECS))
  while (( SECONDS < deadline )); do
    if endpoint_healthy; then
      log "endpoint healthy at $GE_ENDPOINT_URL"
      return 0
    fi
    sleep 1
  done
  log "timed out waiting for healthy endpoint at $GE_ENDPOINT_URL"
  return 1
}

monitor() {
  local misses=0
  log "monitoring $GE_ENDPOINT_URL (interval=${GE_PROBE_INTERVAL_SECS}s)"
  while true; do
    sleep "$GE_PROBE_INTERVAL_SECS" &
    wait "$!" || true
    if endpoint_healthy; then
      misses=0
    else
      misses=$((misses + 1))
      log "health probe failed ($misses/2)"
      if (( misses >= 2 )); then
        log "Gravity Engine closed cleanly; exiting 0 without reopening"
        exit 0
      fi
    fi
  done
}

main() {
  if endpoint_healthy; then
    log "Swarm Galaxy already running and healthy; attaching monitor"
    monitor
  fi

  if is_game_mode; then
    log "detected Game Mode session"
    local deadline=$((SECONDS + GE_STARTUP_TIMEOUT_SECS))
    while (( SECONDS < deadline )); do
      if steam_ready; then
        break
      fi
      sleep 1
    done
    if ! steam_ready; then
      log "Steam did not become ready before timeout in Game Mode"
      exit 1
    fi
    launch_via_steam_tile
  else
    log "detected Desktop Mode session"
    if steam_ready; then
      launch_via_steam_tile
    else
      local waited=0
      while (( waited < GE_DESKTOP_DIRECT_FALLBACK_SECS )); do
        if steam_ready; then
          break
        fi
        sleep 1
        waited=$((waited + 1))
      done
      if steam_ready; then
        launch_via_steam_tile
      else
        log "Steam not ready after ${GE_DESKTOP_DIRECT_FALLBACK_SECS}s in Desktop Mode; falling back to direct AppImage"
        launch_direct_appimage
      fi
    fi
  fi

  if ! wait_for_health; then
    exit 1
  fi
  monitor
}

main "$@"
