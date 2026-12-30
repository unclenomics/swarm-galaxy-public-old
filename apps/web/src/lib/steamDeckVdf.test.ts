import { describe, expect, it } from "vite-plus/test";

import raw from "../../../../docs/steam-deck/controller_neptune_gravity_engine.vdf?raw";
import { resolveDeckKeyboardAction } from "./gamepadNav";

interface VdfNode {
  [key: string]: string | VdfNode | VdfNode[];
}

function parseVdf(source: string): VdfNode {
  const tokens: string[] = [];
  const regex = /"([^"]*)"|([{}])/g;
  for (let match = regex.exec(source); match !== null; match = regex.exec(source)) {
    tokens.push(match[1] !== undefined ? `"${match[1]}"` : match[2]!);
  }
  let idx = 0;

  const parseBlock = (): VdfNode => {
    const obj: VdfNode = {};
    while (idx < tokens.length) {
      const token = tokens[idx++]!;
      if (token === "}") break;
      if (!token.startsWith('"')) continue;
      const key = token.slice(1, -1);
      const next = tokens[idx];
      let value: string | VdfNode;
      if (next === "{") {
        idx++;
        value = parseBlock();
      } else if (next?.startsWith('"')) {
        idx++;
        value = next.slice(1, -1);
      } else {
        continue;
      }
      const existing = obj[key];
      if (existing === undefined) {
        obj[key] = value;
      } else if (Array.isArray(existing)) {
        existing.push(value as VdfNode);
      } else {
        obj[key] = [existing as VdfNode, value as VdfNode];
      }
    }
    return obj;
  };

  return parseBlock();
}

function getBinding(group: VdfNode, inputName: string): string | undefined {
  const inputs = group.inputs as VdfNode | undefined;
  const input = inputs?.[inputName] as VdfNode | undefined;
  const activators = input?.activators as VdfNode | undefined;
  const fullPress = activators?.Full_Press as VdfNode | undefined;
  const bindings = fullPress?.bindings as VdfNode | undefined;
  return typeof bindings?.binding === "string" ? bindings.binding : undefined;
}

describe("controller_neptune_gravity_engine.vdf (mouse-first, zero XInput / OSK)", () => {
  const parsed = parseVdf(raw);
  const root = parsed.controller_mappings as VdfNode;
  const groups = (Array.isArray(root.group) ? root.group : [root.group]) as VdfNode[];
  const groupById = new Map(groups.map((g) => [String(g.id), g]));
  const preset = root.preset as VdfNode;
  const presetBindings = preset.group_source_bindings as Record<string, string>;

  it("contains zero xinput_button, zero output_trigger, and zero SHOW_KEYBOARD bindings", () => {
    expect(raw).not.toMatch(/xinput_button/i);
    expect(raw).not.toMatch(/output_trigger/i);
    expect(raw).not.toMatch(/SHOW_KEYBOARD/i);
    expect(root.minor_revision).toBe("4");
  });

  it("binds mouse-first trackpads, triggers, sticks, and scroll wheels cleanly", () => {
    // Right trackpad: absolute mouse + LMB click
    const rightTrackpad = groupById.get("2")!;
    expect(rightTrackpad.mode).toBe("absolute_mouse");
    expect(getBinding(rightTrackpad, "click")).toBe("mouse_button LEFT");
    expect(presetBindings["2"]).toBe("right_trackpad active");

    // Left trackpad: active scrollwheel + middle click
    const leftTrackpad = groupById.get("1")!;
    expect(leftTrackpad.mode).toBe("scrollwheel");
    expect(getBinding(leftTrackpad, "scroll_clockwise")).toBe("mouse_wheel DOWN");
    expect(getBinding(leftTrackpad, "scroll_counterclockwise")).toBe("mouse_wheel UP");
    expect(getBinding(leftTrackpad, "click")).toBe("mouse_button MIDDLE");
    expect(presetBindings["1"]).toBe("left_trackpad active");

    // Left stick: joystick_mouse + L3 = F7 zoom lens
    const leftStick = groupById.get("3")!;
    expect(leftStick.mode).toBe("joystick_mouse");
    expect(getBinding(leftStick, "click")).toBe("key_press F7");

    // L2 = RMB, R2 = LMB
    expect(getBinding(groupById.get("4")!, "edge")).toBe("mouse_button RIGHT");
    expect(getBinding(groupById.get("5")!, "edge")).toBe("mouse_button LEFT");

    // Right stick: scroll UP/DOWN + R3 = RMB
    const rightStick = groupById.get("8")!;
    expect(rightStick.mode).toBe("dpad");
    expect(getBinding(rightStick, "dpad_north")).toBe("mouse_wheel UP");
    expect(getBinding(rightStick, "dpad_south")).toBe("mouse_wheel DOWN");
    expect(getBinding(rightStick, "click")).toBe("mouse_button RIGHT");
  });

  it("matches every keyboard hotkey binding with resolveDeckKeyboardAction", () => {
    const face = groupById.get("0")!;
    expect(getBinding(face, "button_a")).toBe("mouse_button LEFT");
    expect(getBinding(face, "button_b")).toBe(
      "key_press LEFT_ALT, key_press LEFT_SHIFT, key_press B",
    );
    expect(getBinding(face, "button_x")).toBe(
      "key_press LEFT_ALT, key_press LEFT_SHIFT, key_press X",
    );
    expect(getBinding(face, "button_y")).toBe(
      "key_press LEFT_ALT, key_press LEFT_SHIFT, key_press Y",
    );

    const switches = groupById.get("6")!;
    expect(getBinding(switches, "left_bumper")).toBe("key_press F17");
    expect(getBinding(switches, "right_bumper")).toBe("key_press F18");
    expect(getBinding(switches, "button_menu")).toBe("key_press F24");
    expect(getBinding(switches, "button_escape")).toBe(
      "key_press LEFT_ALT, key_press LEFT_SHIFT, key_press H",
    );
    expect(getBinding(switches, "button_back_left_upper")).toBe("key_press F13");
    expect(getBinding(switches, "button_back_left")).toBe("key_press F14");
    expect(getBinding(switches, "button_back_right_upper")).toBe("key_press F15");
    expect(getBinding(switches, "button_back_right")).toBe("key_press F16");

    const dpad = groupById.get("7")!;
    expect(getBinding(dpad, "dpad_north")).toBe("key_press F21");
    expect(getBinding(dpad, "dpad_south")).toBe("key_press F22");
    expect(getBinding(dpad, "dpad_west")).toBe("key_press F23");
    expect(getBinding(dpad, "dpad_east")).toBe("mouse_button RIGHT");

    // Verify gamepadNav.resolveDeckKeyboardAction recognizes every emitted chord/key
    expect(resolveDeckKeyboardAction({ code: "F13" })).toEqual({ kind: "hotkey", key: "l4" });
    expect(resolveDeckKeyboardAction({ code: "F14" })).toEqual({ kind: "hotkey", key: "l5" });
    expect(resolveDeckKeyboardAction({ code: "F15" })).toEqual({ kind: "hotkey", key: "r4" });
    expect(resolveDeckKeyboardAction({ code: "F16" })).toEqual({ kind: "hotkey", key: "r5" });
    expect(resolveDeckKeyboardAction({ code: "F17" })).toEqual({ kind: "tab", dir: -1 });
    expect(resolveDeckKeyboardAction({ code: "F18" })).toEqual({ kind: "tab", dir: 1 });
    expect(resolveDeckKeyboardAction({ code: "F21" })).toEqual({ kind: "hotkey", key: "du" });
    expect(resolveDeckKeyboardAction({ code: "F22" })).toEqual({ kind: "hotkey", key: "dd" });
    expect(resolveDeckKeyboardAction({ code: "F23" })).toEqual({ kind: "hotkey", key: "dl" });
    expect(resolveDeckKeyboardAction({ code: "F24" })).toEqual({ kind: "hotkey", key: "select" });
    expect(
      resolveDeckKeyboardAction({ code: "KeyB", key: "B", altKey: true, shiftKey: true }),
    ).toEqual({ kind: "back" });
    expect(
      resolveDeckKeyboardAction({ code: "KeyH", key: "H", altKey: true, shiftKey: true }),
    ).toEqual({ kind: "legend-toggle" });
    expect(
      resolveDeckKeyboardAction({ code: "KeyX", key: "X", altKey: true, shiftKey: true }),
    ).toEqual({ kind: "hotkey", key: "x" });
    expect(
      resolveDeckKeyboardAction({ code: "KeyY", key: "Y", altKey: true, shiftKey: true }),
    ).toEqual({ kind: "hotkey", key: "y" });
  });
});
