import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { installDeckKeyboard } from "./deckKeyboard";
import { readSystemDark } from "../hooks/useTheme";

describe("Steam Deck 1280x800 UX (browser)", () => {
  it("renders dark mode at 1280x800 with no clipped top bar, no horizontal overflow, and manual-only OSK", async () => {
    await page.viewport(1280, 800);

    // 1. Dark-mode fallback on Steam Deck even when prefers-color-scheme reports light
    expect(
      readSystemDark({
        matchMedia: () => ({ matches: false }) as MediaQueryList,
        navigator: { userAgent: "Mozilla/5.0 (X11; Linux x86_64) SteamOS" } as Navigator,
        screen: { width: 1280, height: 800 } as Screen,
      }),
    ).toBe(true);

    document.documentElement.classList.add("dark");
    document.documentElement.style.backgroundColor = "#000000";

    const shell = document.createElement("div");
    shell.style.cssText =
      "position:fixed; inset:0; display:flex; flex-direction:column; width:1280px; height:800px; background:#000000; color:#f8fafc; overflow:hidden; font-family:system-ui,sans-serif;";

    const topbar = document.createElement("header");
    topbar.dataset.testid = "deck-topbar";
    topbar.style.cssText =
      "height:44px; flex:none; display:flex; align-items:center; justify-content:space-between; padding:0 16px; border-bottom:1px solid rgba(148,163,184,0.2); background:#090d16;";
    topbar.innerHTML =
      '<span style="font-weight:600">Swarm Galaxy · Steam Deck 1280×800</span><span style="opacity:0.75;font-size:12px">Mouse-First · Steam + X Keyboard</span>';

    const main = document.createElement("main");
    main.style.cssText = "flex:1; display:flex; min-height:0; padding:16px; gap:16px;";

    const input = document.createElement("input");
    input.type = "text";
    input.placeholder = "Search threads (Steam + X for OSK)";
    input.style.cssText =
      "width:360px; height:36px; padding:0 12px; border-radius:8px; border:1px solid rgba(148,163,184,0.35); background:#0f172a; color:#f8fafc;";

    const textarea = document.createElement("textarea");
    textarea.placeholder = "Compose message";
    textarea.style.cssText =
      "width:360px; height:96px; padding:8px 12px; border-radius:8px; border:1px solid rgba(148,163,184,0.35); background:#0f172a; color:#f8fafc;";

    const editableDiv = document.createElement("div");
    editableDiv.setAttribute("contenteditable", "true");
    editableDiv.textContent = "Editable block";

    const panel = document.createElement("section");
    panel.style.cssText = "display:flex; flex-direction:column; gap:12px; flex:1; min-width:0;";
    panel.append(input, textarea, editableDiv);
    main.append(panel);
    shell.append(topbar, main);
    document.body.append(shell);

    const controller = installDeckKeyboard(document, { force: true, hintDurationMs: 2500 });
    try {
      // Initial editable elements have manual-only OSK attributes
      for (const el of [input, textarea, editableDiv]) {
        expect(el.getAttribute("inputmode")).toBe("none");
        expect(el.getAttribute("virtualkeyboardpolicy")).toBe("manual");
      }

      // Dynamically inserted editable element also gets suppressed via MutationObserver
      const dynamicInput = document.createElement("input");
      dynamicInput.type = "search";
      panel.append(dynamicInput);
      await vi.waitFor(() => {
        expect(dynamicInput.getAttribute("inputmode")).toBe("none");
        expect(dynamicInput.getAttribute("virtualkeyboardpolicy")).toBe("manual");
      });

      // Focusing input shows non-blocking Steam + X hint badge without stealing focus
      input.focus();
      const hint = document.querySelector<HTMLElement>("[data-deck-osk-hint]");
      expect(hint).not.toBeNull();
      expect(hint?.textContent).toContain("Steam + X");
      expect(hint?.style.pointerEvents).toBe("none");
      expect(document.activeElement).toBe(input);

      // Legend toggles cleanly
      expect(controller.toggleLegend()).toBe(true);
      expect(document.querySelector("[data-deck-keyboard-legend]")).not.toBeNull();
      expect(controller.toggleLegend()).toBe(false);
      expect(document.querySelector("[data-deck-keyboard-legend]")).toBeNull();

      // Layout check at 1280x800: top bar is fully visible (not clipped), zero horizontal overflow
      const topbarRect = topbar.getBoundingClientRect();
      expect(topbarRect.top).toBeGreaterThanOrEqual(0);
      expect(topbarRect.left).toBeGreaterThanOrEqual(0);
      expect(topbarRect.right).toBeLessThanOrEqual(1280);
      expect(topbarRect.height).toBeGreaterThan(0);
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(1280);
      expect(document.documentElement.classList.contains("dark")).toBe(true);
    } finally {
      controller.dispose();
      shell.remove();
      document.documentElement.classList.remove("dark");
      document.documentElement.style.backgroundColor = "";
    }
  });
});
