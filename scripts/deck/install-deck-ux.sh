#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
SYSTEMD_USER_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
BIN_DIR="$HOME/galaxy/bin"
STEAM_INPUT_DIR="$HOME/galaxy/steam-input"

mkdir -p "$SYSTEMD_USER_DIR" "$BIN_DIR" "$STEAM_INPUT_DIR"

install -m 0755 "$SCRIPT_DIR/ge_worker_launch.sh" "$BIN_DIR/ge_worker_launch.sh"
install -m 0755 "$SCRIPT_DIR/heartbeat.sh" "$BIN_DIR/heartbeat.sh"
install -m 0644 "$SCRIPT_DIR/ge-worker.service" "$SYSTEMD_USER_DIR/ge-worker.service"
install -m 0644 "$SCRIPT_DIR/deck-heartbeat.service" "$SYSTEMD_USER_DIR/deck-heartbeat.service"

install -m 0644 \
  "$REPO_ROOT/docs/steam-deck/controller_neptune_gravity_engine.vdf" \
  "$STEAM_INPUT_DIR/controller_neptune_gravity_engine.vdf"
install -m 0755 "$SCRIPT_DIR/apply-steam-input.sh" "$STEAM_INPUT_DIR/apply-steam-input.sh"

if command -v systemctl >/dev/null 2>&1; then
  systemctl --user daemon-reload
  systemctl --user enable ge-worker.service deck-heartbeat.service
  echo "enabled ge-worker.service and deck-heartbeat.service"
else
  echo "note: systemctl not available; units copied to $SYSTEMD_USER_DIR"
fi

SOURCE_VDF="$STEAM_INPUT_DIR/controller_neptune_gravity_engine.vdf" \
  bash "$STEAM_INPUT_DIR/apply-steam-input.sh"

echo "Steam Deck UX installation complete."
