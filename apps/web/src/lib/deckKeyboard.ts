// Manual-only Steam Deck OSK suppression: sets inputmode="none" and virtualkeyboardpolicy="manual"
// on editable fields so SteamOS only opens the keyboard on explicit Steam + X, with a non-blocking hint.

const TEXT_INPUT_TYPES = new Set([
  "",
  "text",
  "search",
  "url",
  "tel",
  "email",
  "password",
  "number",
]);

const DEFAULT_HINT_DURATION_MS = 2600;
const HINT_ATTR = "data-deck-osk-hint";
const LEGEND_ATTR = "data-deck-keyboard-legend";

export interface DeckKeyboardController {
  readonly toggleLegend: () => boolean;
  readonly isLegendVisible: () => boolean;
  readonly dispose: () => void;
}

export interface InstallDeckKeyboardOptions {
  readonly force?: boolean;
  readonly hintDurationMs?: number;
}

export function isDeckKeyboardWindow(
  win:
    | (Pick<Window, "navigator" | "screen"> & { readonly desktopBridge?: unknown })
    | null
    | undefined = typeof window !== "undefined" ? window : undefined,
): boolean {
  if (!win || !win.desktopBridge) return false;
  const ua = win.navigator?.userAgent ?? "";
  if (/SteamOS|Steam Deck/i.test(ua)) return true;
  const width = win.screen?.width ?? 0;
  const height = win.screen?.height ?? 0;
  return (
    /Linux x86_64/i.test(ua) &&
    ((width === 1280 && height === 800) || (width === 800 && height === 1280))
  );
}

export function isEditableTextElement(el: Element | null): el is HTMLElement {
  if (!el) return false;
  const tag = el.tagName?.toUpperCase();
  if (tag === "TEXTAREA") return true;
  if (tag === "INPUT") {
    const type = (el.getAttribute("type") ?? "").trim().toLowerCase();
    return TEXT_INPUT_TYPES.has(type);
  }
  if (el.hasAttribute("contenteditable")) {
    const value = (el.getAttribute("contenteditable") ?? "").trim().toLowerCase();
    return value !== "false";
  }
  return false;
}

export function suppressAutoOskOnElement(el: HTMLElement): void {
  if (el.getAttribute("inputmode") !== "none") {
    el.setAttribute("inputmode", "none");
  }
  if (el.getAttribute("virtualkeyboardpolicy") !== "manual") {
    el.setAttribute("virtualkeyboardpolicy", "manual");
  }
}

function suppressEditableSubtree(root: ParentNode): void {
  if (root instanceof Element && isEditableTextElement(root)) {
    suppressAutoOskOnElement(root);
  }
  if (typeof root.querySelectorAll !== "function") return;
  const nodes = root.querySelectorAll("input, textarea, [contenteditable]");
  for (const node of nodes) {
    if (isEditableTextElement(node)) {
      suppressAutoOskOnElement(node);
    }
  }
}

export function installDeckKeyboard(
  doc: Document,
  options: InstallDeckKeyboardOptions = {},
): DeckKeyboardController {
  const win = doc.defaultView;
  if (!options.force && !isDeckKeyboardWindow(win)) {
    return {
      toggleLegend: () => false,
      isLegendVisible: () => false,
      dispose: () => {},
    };
  }

  const hintDurationMs = options.hintDurationMs ?? DEFAULT_HINT_DURATION_MS;
  let disposed = false;
  let hintEl: HTMLDivElement | null = null;
  let hintTimer: ReturnType<typeof setTimeout> | null = null;
  let legendEl: HTMLDivElement | null = null;
  let legendVisible = false;

  const ensureHintElement = (): HTMLDivElement | null => {
    if (!doc.body) return null;
    if (hintEl && hintEl.isConnected) return hintEl;
    const el = doc.createElement("div");
    el.setAttribute(HINT_ATTR, "true");
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    el.tabIndex = -1;
    el.textContent = "Steam + X · Keyboard";
    el.style.cssText = [
      "position:fixed",
      "z-index:2147483646",
      "pointer-events:none",
      "user-select:none",
      "padding:4px 8px",
      "border-radius:6px",
      "background:rgba(15,23,42,0.9)",
      "color:#f8fafc",
      "border:1px solid rgba(148,163,184,0.35)",
      "font:500 11px/1.3 system-ui,-apple-system,sans-serif",
      "letter-spacing:0.01em",
      "box-shadow:0 4px 12px rgba(0,0,0,0.35)",
      "opacity:0",
      "transition:opacity 180ms ease-out",
    ].join(";");
    doc.body.append(el);
    hintEl = el;
    return el;
  };

  const showHintFor = (target: HTMLElement) => {
    if (disposed) return;
    const el = ensureHintElement();
    if (!el) return;
    const rect =
      typeof target.getBoundingClientRect === "function"
        ? target.getBoundingClientRect()
        : { left: 16, top: 48, bottom: 80, right: 200, width: 184, height: 32 };
    const viewportW = win?.innerWidth || 1280;
    const viewportH = win?.innerHeight || 800;
    const left = Math.min(Math.max(8, Math.round(rect.left)), Math.max(8, viewportW - 168));
    const preferredTop = rect.top >= 36 ? rect.top - 30 : rect.bottom + 6;
    const top = Math.min(Math.max(8, Math.round(preferredTop)), Math.max(8, viewportH - 32));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.style.opacity = "1";
    el.dataset.visible = "true";

    if (hintTimer !== null) clearTimeout(hintTimer);
    hintTimer = setTimeout(() => {
      hintTimer = null;
      if (hintEl) {
        hintEl.style.opacity = "0";
        hintEl.dataset.visible = "false";
      }
    }, hintDurationMs);
  };

  const handleInteraction = (event: Event) => {
    if (disposed) return;
    const target = event.target instanceof Element ? event.target : null;
    const editable = isEditableTextElement(target)
      ? target
      : (target?.closest("input, textarea, [contenteditable]") ?? null);
    if (!isEditableTextElement(editable)) return;
    suppressAutoOskOnElement(editable);
    if (event.type === "focus" || event.type === "click") {
      showHintFor(editable);
    }
  };

  suppressEditableSubtree(doc);

  let observer: MutationObserver | null = null;
  const observeRoot = doc.documentElement ?? doc.body;
  if (observeRoot && typeof MutationObserver !== "undefined") {
    observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "attributes" && record.target instanceof Element) {
          if (isEditableTextElement(record.target)) {
            suppressAutoOskOnElement(record.target);
          }
          continue;
        }
        for (const node of record.addedNodes) {
          if (node instanceof Element) {
            suppressEditableSubtree(node);
          }
        }
      }
    });
    observer.observe(observeRoot, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["contenteditable", "type"],
    });
  }

  doc.addEventListener("pointerdown", handleInteraction, true);
  doc.addEventListener("focus", handleInteraction, true);
  doc.addEventListener("click", handleInteraction, true);

  const toggleLegend = (): boolean => {
    if (disposed || !doc.body) return false;
    legendVisible = !legendVisible;
    if (legendVisible) {
      if (!legendEl || !legendEl.isConnected) {
        const el = doc.createElement("div");
        el.setAttribute(LEGEND_ATTR, "true");
        el.setAttribute("role", "status");
        el.tabIndex = -1;
        el.textContent = "Steam + X · Keyboard";
        el.style.cssText = [
          "position:fixed",
          "right:12px",
          "bottom:12px",
          "z-index:2147483646",
          "pointer-events:none",
          "user-select:none",
          "padding:6px 10px",
          "border-radius:8px",
          "background:rgba(15,23,42,0.92)",
          "color:#f8fafc",
          "border:1px solid rgba(148,163,184,0.4)",
          "font:500 12px/1.3 system-ui,-apple-system,sans-serif",
          "box-shadow:0 6px 16px rgba(0,0,0,0.4)",
        ].join(";");
        doc.body.append(el);
        legendEl = el;
      }
    } else {
      legendEl?.remove();
      legendEl = null;
    }
    return legendVisible;
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    observer?.disconnect();
    observer = null;
    doc.removeEventListener("pointerdown", handleInteraction, true);
    doc.removeEventListener("focus", handleInteraction, true);
    doc.removeEventListener("click", handleInteraction, true);
    if (hintTimer !== null) {
      clearTimeout(hintTimer);
      hintTimer = null;
    }
    hintEl?.remove();
    hintEl = null;
    legendEl?.remove();
    legendEl = null;
    legendVisible = false;
  };

  return {
    toggleLegend,
    isLegendVisible: () => legendVisible,
    dispose,
  };
}
