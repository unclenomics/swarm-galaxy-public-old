import { describe, expect, it } from "vite-plus/test";

import { isSteamDeckBrowser, readSystemDark } from "./useTheme";

describe("useTheme Steam Deck system-dark fallback", () => {
  it("detects Steam Deck from SteamOS/Steam Deck UA or Linux x86_64 1280x800 screen", () => {
    expect(
      isSteamDeckBrowser({
        navigator: { userAgent: "Mozilla/5.0 (X11; Linux x86_64) SteamOS" } as Navigator,
        screen: { width: 1920, height: 1080 } as Screen,
      }),
    ).toBe(true);
    expect(
      isSteamDeckBrowser({
        navigator: { userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36" } as Navigator,
        screen: { width: 1280, height: 800 } as Screen,
      }),
    ).toBe(true);
    expect(
      isSteamDeckBrowser({
        navigator: { userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36" } as Navigator,
        screen: { width: 800, height: 1280 } as Screen,
      }),
    ).toBe(true);
    expect(
      isSteamDeckBrowser({
        navigator: { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" } as Navigator,
        screen: { width: 1280, height: 800 } as Screen,
      }),
    ).toBe(false);
    expect(
      isSteamDeckBrowser({
        navigator: { userAgent: "Mozilla/5.0 (X11; Linux x86_64)" } as Navigator,
        screen: { width: 1920, height: 1080 } as Screen,
      }),
    ).toBe(false);
  });

  it("defaults systemDark to true on Steam Deck even when prefers-color-scheme is light", () => {
    const lightMedia = () => ({ matches: false }) as MediaQueryList;
    const darkMedia = () => ({ matches: true }) as MediaQueryList;

    expect(
      readSystemDark({
        matchMedia: lightMedia,
        navigator: { userAgent: "Mozilla/5.0 (X11; Linux x86_64) Steam Deck" } as Navigator,
        screen: { width: 1280, height: 800 } as Screen,
      }),
    ).toBe(true);

    expect(
      readSystemDark({
        matchMedia: lightMedia,
        navigator: { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" } as Navigator,
        screen: { width: 1920, height: 1080 } as Screen,
      }),
    ).toBe(false);

    expect(
      readSystemDark({
        matchMedia: darkMedia,
        navigator: { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" } as Navigator,
        screen: { width: 1920, height: 1080 } as Screen,
      }),
    ).toBe(true);
  });
});
