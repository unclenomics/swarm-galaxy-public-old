import { describe, expect, it, vi } from "vite-plus/test";

import {
  installDeckKeyboard,
  isDeckKeyboardWindow,
  isEditableTextElement,
  suppressAutoOskOnElement,
} from "./deckKeyboard";

describe("deckKeyboard manual-only OSK suppression", () => {
  it("detects Steam Deck desktop windows via desktopBridge + SteamOS UA or Linux x86_64 1280x800", () => {
    expect(
      isDeckKeyboardWindow({
        desktopBridge: {},
        navigator: { userAgent: "Mozilla/5.0 (X11; Linux x86_64) SteamOS" } as Navigator,
        screen: { width: 1920, height: 1080 } as Screen,
      }),
    ).toBe(true);
    expect(
      isDeckKeyboardWindow({
        desktopBridge: {},
        navigator: { userAgent: "Mozilla/5.0 (X11; Linux x86_64) Electron/41" } as Navigator,
        screen: { width: 1280, height: 800 } as Screen,
      }),
    ).toBe(true);
    expect(
      isDeckKeyboardWindow({
        desktopBridge: {},
        navigator: { userAgent: "Mozilla/5.0 (X11; Linux x86_64) Electron/41" } as Navigator,
        screen: { width: 800, height: 1280 } as Screen,
      }),
    ).toBe(true);
    // Without desktopBridge (regular browser) or non-Deck host: disabled.
    expect(
      isDeckKeyboardWindow({
        navigator: { userAgent: "Mozilla/5.0 (X11; Linux x86_64) SteamOS" } as Navigator,
        screen: { width: 1280, height: 800 } as Screen,
      }),
    ).toBe(false);
    expect(
      isDeckKeyboardWindow({
        desktopBridge: {},
        navigator: { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" } as Navigator,
        screen: { width: 1280, height: 800 } as Screen,
      }),
    ).toBe(false);
  });

  it("identifies editable text elements and excludes non-text inputs", () => {
    const makeEl = (tag: string, attrs: Record<string, string> = {}) =>
      ({
        tagName: tag.toUpperCase(),
        getAttribute: (name: string) => attrs[name] ?? null,
        hasAttribute: (name: string) => name in attrs,
        setAttribute: (name: string, val: string) => {
          attrs[name] = val;
        },
      }) as unknown as HTMLElement;

    expect(isEditableTextElement(makeEl("input"))).toBe(true);
    expect(isEditableTextElement(makeEl("input", { type: "text" }))).toBe(true);
    expect(isEditableTextElement(makeEl("input", { type: "search" }))).toBe(true);
    expect(isEditableTextElement(makeEl("input", { type: "password" }))).toBe(true);
    expect(isEditableTextElement(makeEl("input", { type: "checkbox" }))).toBe(false);
    expect(isEditableTextElement(makeEl("input", { type: "button" }))).toBe(false);
    expect(isEditableTextElement(makeEl("textarea"))).toBe(true);
    expect(isEditableTextElement(makeEl("div", { contenteditable: "true" }))).toBe(true);
    expect(isEditableTextElement(makeEl("div", { contenteditable: "" }))).toBe(true);
    expect(isEditableTextElement(makeEl("div", { contenteditable: "false" }))).toBe(false);
    expect(isEditableTextElement(makeEl("button"))).toBe(false);

    const attrs: Record<string, string> = { type: "text" };
    const input = makeEl("input", attrs);
    suppressAutoOskOnElement(input);
    expect(attrs.inputmode).toBe("none");
    expect(attrs.virtualkeyboardpolicy).toBe("manual");
  });

  it("returns a no-op controller on non-Deck windows when force is not set", () => {
    const fakeDoc = {
      defaultView: {
        navigator: { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
        screen: { width: 1920, height: 1080 },
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as Document;

    const controller = installDeckKeyboard(fakeDoc);
    expect(controller.isLegendVisible()).toBe(false);
    expect(controller.toggleLegend()).toBe(false);
    expect(fakeDoc.addEventListener).not.toHaveBeenCalled();
    controller.dispose();
  });
});
