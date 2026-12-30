# Swarm Galaxy on the Steam Deck: controller controls

Swarm Galaxy uses a **pure mouse-first + OSK-safe keyboard** Steam Deck control scheme (D-pad focus-ring navigation, XInput bindings, and `SHOW_KEYBOARD` are completely absent).

See [`docs/steam-deck-controls.md`](../steam-deck-controls.md) for the complete specification, including:

- Steam Input VDF layout (`docs/steam-deck/controller_neptune_gravity_engine.vdf`, `minor_revision "4"`) for `AppId 3687743182` (`Swarm Galaxy`)
- Mouse cursor (`Right Trackpad` + `Left Stick`), clicks (`Trackpad click` / `R2` / `A` = Left Click, `L2` / `D-pad Right` / `R3` = Right Click), scroll (`Left Trackpad` scroll wheel + `Right Stick`), and `L3` (`F7`) zoom lens
- Manual-only OSK via **Steam + X** with automatic `inputmode="none"` / `virtualkeyboardpolicy="manual"` suppression (`apps/web/src/lib/deckKeyboard.ts`)
- `L1`/`R1` (`F17`/`F18`) major tab switching, `B`/`Start` (`Alt+Shift+B`/`Alt+Shift+H`), and the 10 per-tab hotkeys (`F13`–`F16`, `F21`–`F24`, `Alt+Shift+X`/`Y`)
- Live Deck installation and Steam Input apply via `scripts/deck/install-deck-ux.sh` and `scripts/deck/apply-steam-input.sh`
