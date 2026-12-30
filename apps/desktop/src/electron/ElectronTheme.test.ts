import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";

import type { LinuxColorScheme } from "./LinuxColorScheme.ts";

const { nativeTheme } = vi.hoisted(() => ({
  nativeTheme: { themeSource: "system" as "system" | "light" | "dark" },
}));

vi.mock("electron", () => ({ nativeTheme }));

import * as ElectronTheme from "./ElectronTheme.ts";

function setup() {
  nativeTheme.themeSource = "system";
  const portal: { report: (scheme: LinuxColorScheme) => void; stopped: boolean } = {
    report: () => undefined,
    stopped: false,
  };
  const watch = (onChange: (scheme: LinuxColorScheme) => void) => {
    portal.report = onChange;
    return {
      stop: () => {
        portal.stopped = true;
      },
    };
  };
  return { portal, watch };
}

describe("ElectronTheme", () => {
  it.effect("resolves the system appearance from the desktop color scheme as it changes", () =>
    Effect.gen(function* () {
      const { portal, watch } = setup();
      const theme = yield* ElectronTheme.makeWith(watch);
      yield* theme.setSource("system");

      portal.report("dark");
      assert.equal(nativeTheme.themeSource, "dark");
      portal.report("light");
      assert.equal(nativeTheme.themeSource, "light");
      portal.report(null);
      assert.equal(nativeTheme.themeSource, "system");
    }),
  );

  it.effect("keeps an explicit appearance over the desktop color scheme", () =>
    Effect.gen(function* () {
      const { portal, watch } = setup();
      const theme = yield* ElectronTheme.makeWith(watch);
      portal.report("dark");

      yield* theme.setSource("light");
      portal.report("dark");
      assert.equal(nativeTheme.themeSource, "light");

      yield* theme.setSource("system");
      assert.equal(nativeTheme.themeSource, "dark");
    }),
  );

  it.effect("leaves the system appearance to Electron when the portal is unavailable", () =>
    Effect.gen(function* () {
      setup();
      const theme = yield* ElectronTheme.makeWith(() => {
        throw new Error("no session bus");
      });
      yield* theme.setSource("system");
      assert.equal(nativeTheme.themeSource, "system");
    }),
  );

  it("detects Steam Deck environments from SteamOS and gamescope variables", () => {
    assert.isFalse(ElectronTheme.isSteamDeckEnvironment({}));
    assert.isTrue(ElectronTheme.isSteamDeckEnvironment({ SteamDeck: "1" }));
    assert.isTrue(ElectronTheme.isSteamDeckEnvironment({ SteamOS: "1" }));
    assert.isTrue(ElectronTheme.isSteamDeckEnvironment({ STEAMOS: "1" }));
    assert.isTrue(ElectronTheme.isSteamDeckEnvironment({ SteamGamepadUI: "1" }));
    assert.isTrue(ElectronTheme.isSteamDeckEnvironment({ STEAM_GAMEPADUI: "1" }));
    assert.isTrue(ElectronTheme.isSteamDeckEnvironment({ SteamTenfoot: "1" }));
    assert.isTrue(ElectronTheme.isSteamDeckEnvironment({ XDG_CURRENT_DESKTOP: "gamescope" }));
    assert.isTrue(ElectronTheme.isSteamDeckEnvironment({ GAMESCOPE_WAYLAND_DISPLAY: "wayland-0" }));
    assert.isFalse(ElectronTheme.isSteamDeckEnvironment({ GAMESCOPE_WAYLAND_DISPLAY: "   " }));
  });

  it.effect("defaults to dark on Steam Deck while honoring explicit light overrides", () =>
    Effect.gen(function* () {
      const { portal, watch } = setup();
      const theme = yield* ElectronTheme.makeWith(watch, { defaultSystemScheme: "dark" });
      assert.equal(nativeTheme.themeSource, "dark");

      // Portal reports no preference (null): stays dark.
      portal.report(null);
      assert.equal(nativeTheme.themeSource, "dark");

      // Portal reports explicit prefer-light: honored.
      portal.report("light");
      assert.equal(nativeTheme.themeSource, "light");

      // Portal clears preference again: returns to dark default.
      portal.report(null);
      assert.equal(nativeTheme.themeSource, "dark");

      // Explicit user setSource("light") overrides dark default.
      yield* theme.setSource("light");
      assert.equal(nativeTheme.themeSource, "light");

      yield* theme.setSource("system");
      assert.equal(nativeTheme.themeSource, "dark");
    }),
  );

  it.effect("keeps dark default on Steam Deck when the portal is unavailable", () =>
    Effect.gen(function* () {
      setup();
      const theme = yield* ElectronTheme.makeWith(
        () => {
          throw new Error("no session bus");
        },
        { defaultSystemScheme: "dark" },
      );
      assert.equal(nativeTheme.themeSource, "dark");
      yield* theme.setSource("system");
      assert.equal(nativeTheme.themeSource, "dark");
    }),
  );
});
