# Steam Deck Mouse-First Controls

Swarm Galaxy uses a **pure mouse-first + OSK-safe keyboard** Steam Deck control scheme. D-pad focus-ring navigation is removed completely, and the Steam Input template emits **zero `xinput_button`, zero `output_trigger`, and zero `SHOW_KEYBOARD` bindings** so SteamOS never triggers XInput focus-ring glitches or unwanted on-screen keyboard popups.

---

## 1. Steam Input VDF Mapping (`AppId 3687743182`, `Swarm Galaxy`)

Template source: [`docs/steam-deck/controller_neptune_gravity_engine.vdf`](./steam-deck/controller_neptune_gravity_engine.vdf) (`minor_revision "4"`)

| Physical Deck Control      | Steam Input Mode / Source                   | Output Binding                                                                 | Client Behavior                                                                     |
| -------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| **Right Trackpad**         | `right_trackpad` (`absolute_mouse`, active) | OS Mouse + Click = `mouse_button LEFT`                                         | Move OS mouse cursor; press = **Left Click**                                        |
| **Left Trackpad**          | `left_trackpad` (`scrollwheel`, active)     | CW = `mouse_wheel DOWN`, CCW = `mouse_wheel UP`, Click = `mouse_button MIDDLE` | Smooth scroll wheel + Middle Click                                                  |
| **Left Joystick**          | `joystick` (`joystick_mouse`, active)       | OS Mouse + L3 = `key_press F7`                                                 | Move OS mouse cursor; hold **L3** to zoom and release to close the lens             |
| **Right Trigger (R2)**     | `right_trigger` (`trigger`, active)         | Full press = `mouse_button LEFT`                                               | **Left Click** (no analog XInput `output_trigger`)                                  |
| **Left Trigger (L2)**      | `left_trigger` (`trigger`, active)          | Full press = `mouse_button RIGHT`                                              | **Right Click** (no analog XInput `output_trigger`)                                 |
| **Right Joystick**         | `right_joystick` (`dpad`, active)           | Up/Down = `mouse_wheel UP/DOWN`, R3 = `mouse_button RIGHT`                     | Scroll hovered container; R3 = **Right Click**                                      |
| **A**                      | `button_diamond` → `button_a`               | `mouse_button LEFT`                                                            | **Left Click**                                                                      |
| **B**                      | `button_diamond` → `button_b`               | `Alt+Shift+B`                                                                  | `back` (close modal/picker on `/galaxy`)                                            |
| **X**                      | `button_diamond` → `button_x`               | `Alt+Shift+X`                                                                  | Hotkey `hotkey:x` (**never** bound to `SHOW_KEYBOARD`)                              |
| **Y**                      | `button_diamond` → `button_y`               | `Alt+Shift+Y`                                                                  | Hotkey `hotkey:y`                                                                   |
| **L1 (LB) / R1 (RB)**      | `switch` → `left_bumper` / `right_bumper`   | `key_press F17` / `key_press F18`                                              | Major tabs prev / next (`tab-prev` / `tab-next`)                                    |
| **Select (View)**          | `switch` → `button_menu`                    | `key_press F24`                                                                | Hotkey `hotkey:select`                                                              |
| **Start (Menu)**           | `switch` → `button_escape`                  | `Alt+Shift+H`                                                                  | `legend-toggle` (board legend on `/galaxy`, `Steam + X · Keyboard` badge elsewhere) |
| **L4 / L5 / R4 / R5**      | `switch` → rear grips                       | `key_press F13` / `F14` / `F15` / `F16`                                        | Hotkeys `hotkey:l4`, `hotkey:l5`, `hotkey:r4`, `hotkey:r5`                          |
| **D-pad Up / Down / Left** | `dpad` → north / south / west               | `key_press F21` / `F22` / `F23`                                                | Hotkeys `hotkey:du`, `hotkey:dd`, `hotkey:dl`                                       |
| **D-pad Right**            | `dpad` → `dpad_east`                        | `mouse_button RIGHT`                                                           | **Right Click** (never triggers focus navigation)                                   |
| **Steam + X** (OS chord)   | SteamOS global chord (`chord.vdf`)          | SteamOS Keyboard                                                               | Manual-only on-screen keyboard whenever you choose to type                          |

### Why Pure Mouse + OSK-Safe Keyboard Works Better on SteamOS

- **Zero XInput (`xinput_button` / `output_trigger`):** Eliminates Chromium/SteamOS Gamepad focus-ring glitches and accidental Game Mode overlay hijacks.
- **Manual-only OSK (`Steam + X`):** `apps/web/src/lib/deckKeyboard.ts` sets `inputmode="none"` and `virtualkeyboardpolicy="manual"` on all editable text fields (including inside the same-origin `/galaxy` iframe), preventing SteamOS from auto-popping the keyboard on focus while showing a subtle, non-blocking `Steam + X · Keyboard` hint badge.
- **Linux XKB safety:** `gamepadNav.ts` matches `KeyboardEvent.code` (`F13`–`F24`) before `KeyboardEvent.key` because Linux XKB remaps function keys above F12 to `XF86*` keysyms.

---

## 2. GRAVITY ENGINE `postMessage` Bridge (`/galaxy`)

Matches the Swarm Galaxy board contract in `unclenomics/gravity-engine-web` (`galaxy_ui/gamepad.js`).

### Inbound (`parent -> iframe`)

Before sending the first action to a mounted `iframe[data-galaxy-board-frame]`, `gamepadNav.ts` activates exclusive bridge mode:

```ts
{
  type: "sg-deck-action",
  action: "deck-mode",
  source: "t3-shell",
  seq: 1,
  enabled: true,
  exclusiveBridge: true,
}
```

Subsequent messages carry `source: "t3-shell"` and a monotonic integer `seq`:

```ts
{ type: "sg-deck-action", action: "tab-prev" | "tab-next", button: "l1" | "r1", source: "t3-shell", seq }
{ type: "sg-deck-action", action: "back", button: "b", source: "t3-shell", seq }
{ type: "sg-deck-action", action: "legend-toggle", button: "start", source: "t3-shell", seq }
{
  type: "sg-deck-action",
  action: "hotkey:du" | "hotkey:dd" | "hotkey:dl" | "hotkey:x" | "hotkey:y" | "hotkey:select" | "hotkey:l4" | "hotkey:l5" | "hotkey:r4" | "hotkey:r5",
  button: "du" | "dd" | "dl" | "x" | "y" | "select" | "l4" | "l5" | "r4" | "r5",
  source: "t3-shell",
  seq,
}
```

---

## 3. Controls Outside GRAVITY ENGINE (Chat / Settings / Pull Requests)

| Control         | Action Outside the Map                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------ |
| **L1 / R1**     | Cycle major shell views: active chat thread ↔ `/pull-requests` ↔ `/settings/general` ↔ `/galaxy` |
| **Select / L4** | Toggle main sidebar                                                                              |
| **X / R4**      | Toggle right panel                                                                               |
| **D-pad Down**  | Toggle terminal drawer                                                                           |
| **Y**           | Open command palette                                                                             |
| **D-pad Up**    | Open **GRAVITY ENGINE**                                                                          |
| **L5**          | New thread picker (`openCommandPalette({ open: "new-thread-in" })`)                              |
| **R5**          | Toggle Settings (`/settings/general` ↔ last chat thread)                                         |
| **D-pad Left**  | Navigate back (or close Settings back to last chat thread)                                       |
| **Start**       | Toggle `Steam + X · Keyboard` status badge                                                       |

---

## 4. Applying on the Steam Deck (`AppId 3687743182`)

Run the idempotent script from `scripts/deck/apply-steam-input.sh` (installed to `~/galaxy/steam-input/apply-steam-input.sh` by `scripts/deck/install-deck-ux.sh`):

```sh
bash ~/galaxy/steam-input/apply-steam-input.sh
```

Or activate live in Game Mode: **Steam** button → **Swarm Galaxy** → **Controller Settings** → **Current Button Layout** → **Templates** → **Swarm Galaxy (Mouse-First)**.

---

## 5. Verification Tests

```sh
vp test run apps/web/src/lib/gamepadNav.test.ts apps/web/src/lib/deckKeyboard.test.ts apps/web/src/lib/steamDeckVdf.test.ts
vp test run apps/web/src/lib/gamepadNav.browser.test.ts
```
