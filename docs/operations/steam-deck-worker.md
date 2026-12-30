# Steam Deck Worker & Lifecycle Runbook

This runbook covers installing and operating Swarm Galaxy on SteamOS (Steam Deck) from the `dev` branch, including cold-reboot auto-start, Game Mode <-> Desktop Mode switching, clean offline reporting when the user closes the app, and the mouse-first Steam Input layout.

## One-Step Install (Idempotent)

From a checkout of `swarm-galaxy` on the Steam Deck:

```sh
bash scripts/deck/install-deck-ux.sh
```

This installs:

- `~/.config/systemd/user/ge-worker.service` — user service bound to `graphical-session.target` (`After=graphical-session.target steam-launcher.service`, `PartOf=graphical-session.target`, `BindsTo=graphical-session.target`, `Restart=on-failure`).
- `~/.config/systemd/user/deck-heartbeat.service` — lightweight heartbeat reporter writing `~/galaxy/ge-heartbeat.json` and transition logs to `~/galaxy/ge-heartbeat.log`.
- `~/galaxy/bin/ge_worker_launch.sh` and `~/galaxy/bin/heartbeat.sh`.
- `~/galaxy/steam-input/controller_neptune_gravity_engine.vdf` and `~/galaxy/steam-input/apply-steam-input.sh` (copied to Steam templates and applied to `configset_controller_neptune.vdf` for `3687743182` and `gravity engine` with a timestamped backup).

## Cold-Reboot Auto-Start & Mode Switching

- **Game Mode (`gamescope`):** `ge-worker.service` waits for `steam.pid` + `steam.pipe`, inherits Steam's `DISPLAY` and `XAUTHORITY`, and launches `steam steam://rungameid/3687743182`.
- **Desktop Mode:** Prefers the Steam tile if Steam is already running; if Steam is not ready within `GE_DESKTOP_DIRECT_FALLBACK_SECS` (default `15s`), launches `~/galaxy/bin/SwarmGalaxy.AppImage --no-sandbox` directly with `T3CODE_HOME=~/galaxy/ge-home` and `T3CODE_PORT=3774`.
- **Game Mode <-> Desktop Mode switching:** `graphical-session.target` stops `ge-worker.service` with `SIGTERM`. `ge_worker_launch.sh` traps `TERM` and exits `0` cleanly; when the new session's `graphical-session.target` starts, systemd launches `ge-worker.service` fresh for that session.

## Clean Close & Offline Reporting

- Once `http://127.0.0.1:3774/.well-known/t3/environment` reports healthy with the expected `environment-id`, `ge_worker_launch.sh` monitors the endpoint.
- When the user closes Swarm Galaxy (2 consecutive failed probes), `ge_worker_launch.sh` logs a clean offline message and exits `0` — because `Restart=on-failure`, systemd does **not** reopen the closed window.
- On the next tick, `heartbeat.sh` writes `{"at":0,"last_online_at":<ts>,"worker":{"online":false,...}}` to `~/galaxy/ge-heartbeat.json` and records the `online -> offline` transition in `~/galaxy/ge-heartbeat.log`.

## Re-Applying Steam Input Manually

If a Steam client update overwrites `configset_controller_neptune.vdf`, close Steam and run:

```sh
bash ~/galaxy/steam-input/apply-steam-input.sh
```
