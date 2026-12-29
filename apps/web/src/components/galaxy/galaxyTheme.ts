import { type CSSProperties, useSyncExternalStore } from "react";

import { isTrustedGalaxyFrameEvent } from "./galaxyShell";

export const GE_THEME_STORAGE_KEY = "galaxy.theme" as const;
export const GE_THEME_SNAPSHOT_STORAGE_KEY = "galaxy.theme.snapshot" as const;

export const GE_THEME_KEYS = [
  "void",
  "hull",
  "steel",
  "bone",
  "ash",
  "accent",
  "alarm",
  "space1",
  "space2",
  "space3",
  "room1",
  "room2",
  "room3",
  "chart1",
  "chart2",
  "chart3",
  "chart4",
  "chart5",
  "chart6",
  "chart7",
] as const;

export type GalaxyThemeKey = (typeof GE_THEME_KEYS)[number];

export type GalaxyThemeId =
  | "reactor"
  | "siberia"
  | "rust"
  | "olive"
  | "concrete"
  | "oxblood"
  | "desert"
  | "deep"
  | "fallout"
  | "night";

export type GalaxyThemeColors = Readonly<Record<GalaxyThemeKey, string>>;

export interface GalaxyTheme {
  readonly id: GalaxyThemeId;
  readonly name: string;
  readonly colors: GalaxyThemeColors;
}

export interface GalaxyThemeMessage {
  readonly type: "sg-theme-changed";
  readonly id: GalaxyThemeId;
  readonly name: string;
  readonly colors: GalaxyThemeColors;
}

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const TRUSTED_CUSTOM_PROTOCOLS = new Set(["t3code:", "app:"]);

type RawThemeTuple = readonly [GalaxyThemeId, string, string];

const RAW_THEMES: ReadonlyArray<RawThemeTuple> = [
  [
    "reactor",
    "Reactor",
    "07090d 121722 232b3a fff4d9 bfb59d ffb52e ff4a2b ff8a2a c4925e 3fb8e0 8a4f12 4f6482 5fd873  ffb52e 3fb8e0 fff4d9 ff8a2a 8fe08a c795ff 6f9dff",
  ],
  [
    "siberia",
    "Siberia",
    "060d19 0f1c2d 1d3347 f0fbff a8c3d9 67e3ff ff7169 62cdff ffaf78 9a8dff 2c4a85 466789 54efb2  67e3ff ffb576 b49aff 54efb2 f0fbff f68cd4 7096ff",
  ],
  [
    "rust",
    "Rust Belt",
    "100e10 1e1819 342628 fff0d7 cfaf99 ff9c52 ff6168 ff7833 37cbb0 65b8df 843a20 38696c 9be275  ff9c52 46ccce ffda69 b59aff 9be275 f58ec4 fff0d7",
  ],
  [
    "olive",
    "Olive Drab",
    "0b100d 151f18 283527 f7f5d7 bdc29f e5d764 ff7660 e4c742 f5994c 50c7bf 435c2a 51694d 82e4a0  e5d764 63c6ea ffa559 82e4a0 e6a5eb f7f5d7 87a1ff",
  ],
  [
    "concrete",
    "Bunker Concrete",
    "0f1013 1a1c21 303339 f8f6ee bec1c7 ffab45 ff7068 7098ff ff9c4d 52d4e0 284e9e 616676 67e5ae  ffab45 69adff 67e5ae ec91d0 f8f6ee 5edaed b69cff",
  ],
  [
    "oxblood",
    "Oxblood",
    "12090f 23121d 3d1e2d fff0df d8adba ffc461 ff6356 ff5982 e9a75c 8c8ef1 852443 73546e a9e88e  ffc461 54d4cf f58ec6 b198ff a9e88e fff0df 72acff",
  ],
  [
    "desert",
    "Desert Test Site",
    "150e19 251926 412a30 fff0cd e3bd97 ffd16b ff7163 ffa642 ff7591 a18bff 175b6b 80564b 78e9af  ffd16b 5fd5f1 d79cff 78e9af fff0cd ff8fb8 7da3ff",
  ],
  [
    "deep",
    "Submarine",
    "030e17 081e2a 103542 e1fbf6 9fc9ca 4ae9c4 ff7264 17d1c4 f6ad42 609aff 154d78 796041 b0e969  4ae9c4 ffb451 85a2ff e79aeb b0e969 e1fbf6 46c6ff",
  ],
  [
    "fallout",
    "Fallout",
    "0a100e 151f19 28362a f2fbd8 becb99 c5fa42 ff745b a5ee23 c77ffc 3bd4cf 4d5b16 526379 5fe3a3  c5fa42 54c9ed ffa94c c39aff 5fe3a3 f2fbd8 ff97ce",
  ],
  [
    "night",
    "Night Shift",
    "06050c 100f20 222039 fff0db c2b0cf ffb048 ff647a a46dff ff9b47 4abaff 483780 665684 59e0b2  ffb048 4abaff e989d4 59e0b2 fff0db aa87ff ffdd65",
  ],
];

function buildThemeColors(hexList: string): GalaxyThemeColors {
  const parts = hexList.trim().split(/\s+/);
  const colors = {} as Record<GalaxyThemeKey, string>;
  for (let i = 0; i < GE_THEME_KEYS.length; i++) {
    const key = GE_THEME_KEYS[i]!;
    colors[key] = `#${parts[i] ?? "000000"}`;
  }
  return Object.freeze(colors);
}

export const GE_THEMES: ReadonlyArray<GalaxyTheme> = Object.freeze(
  RAW_THEMES.map(([id, name, hex]) =>
    Object.freeze({
      id,
      name,
      colors: buildThemeColors(hex),
    }),
  ),
);

const DEFAULT_THEME: GalaxyTheme = GE_THEMES[0]!;
const THEME_BY_ID = new Map<GalaxyThemeId, GalaxyTheme>(
  GE_THEMES.map((theme) => [theme.id, theme]),
);

// Keep the actual board colors across dock remounts. A board can update a
// palette without changing its id, and storage only holds the selection.
let currentTheme: GalaxyTheme | undefined;
const themeChangeListeners = new Set<() => void>();

function isGalaxyThemeId(value: unknown): value is GalaxyThemeId {
  return typeof value === "string" && THEME_BY_ID.has(value as GalaxyThemeId);
}

function getStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function getGalaxyThemeById(id: string | null | undefined): GalaxyTheme {
  if (!id) return DEFAULT_THEME;
  return THEME_BY_ID.get(id as GalaxyThemeId) ?? DEFAULT_THEME;
}

export function getStoredGalaxyThemeId(): GalaxyThemeId {
  const storage = getStorage();
  if (!storage) return DEFAULT_THEME.id;
  try {
    const raw = storage.getItem(GE_THEME_STORAGE_KEY);
    return isGalaxyThemeId(raw) ? raw : DEFAULT_THEME.id;
  } catch {
    return DEFAULT_THEME.id;
  }
}

function parseGalaxyThemeColors(raw: unknown): GalaxyThemeColors | null {
  if (!raw || typeof raw !== "object") return null;
  const colorRecord = raw as Record<string, unknown>;
  const colors = {} as Record<GalaxyThemeKey, string>;
  for (const key of GE_THEME_KEYS) {
    const value = colorRecord[key];
    if (typeof value !== "string" || !HEX_COLOR_RE.test(value)) {
      return null;
    }
    colors[key] = value;
  }
  return Object.freeze(colors);
}

function readStoredGalaxyThemeSnapshot(expectedId: GalaxyThemeId): GalaxyTheme | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(GE_THEME_SNAPSHOT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object" || parsed.id !== expectedId) return null;
    const colors = parseGalaxyThemeColors(parsed.colors);
    if (colors === null) return null;
    const base = getGalaxyThemeById(expectedId);
    const name =
      typeof parsed.name === "string" && parsed.name.trim().length > 0
        ? parsed.name.trim()
        : base.name;
    return Object.freeze({ id: expectedId, name, colors });
  } catch {
    return null;
  }
}

function readStoredGalaxyTheme(idOverride?: string | null): GalaxyTheme {
  const id =
    idOverride !== undefined
      ? isGalaxyThemeId(idOverride)
        ? idOverride
        : DEFAULT_THEME.id
      : getStoredGalaxyThemeId();
  return readStoredGalaxyThemeSnapshot(id) ?? getGalaxyThemeById(id);
}

export function setStoredGalaxyThemeId(id: GalaxyThemeId): void {
  publishGalaxyTheme(getGalaxyThemeById(id));
}

export function publishGalaxyTheme(resolved: GalaxyTheme): void {
  currentTheme = resolved;
  const storage = getStorage();
  if (storage) {
    try {
      storage.setItem(GE_THEME_STORAGE_KEY, resolved.id);
      storage.setItem(
        GE_THEME_SNAPSHOT_STORAGE_KEY,
        JSON.stringify({ id: resolved.id, name: resolved.name, colors: resolved.colors }),
      );
    } catch {
      // Ignore storage quota or disabled-storage errors.
    }
  }
  for (const listener of themeChangeListeners) {
    listener();
  }
}

export function parseGalaxyThemeMessage(data: unknown): GalaxyThemeMessage | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  if (record.type !== "sg-theme-changed") return null;
  if (!isGalaxyThemeId(record.id)) return null;

  const colors = parseGalaxyThemeColors(record.colors);
  if (colors === null) return null;

  const fallbackName = getGalaxyThemeById(record.id).name;
  const name =
    typeof record.name === "string" && record.name.trim().length > 0
      ? record.name.trim()
      : fallbackName;

  return {
    type: "sg-theme-changed",
    id: record.id,
    name,
    colors,
  };
}

export function buildGalaxyThemeStyle(theme: GalaxyTheme): CSSProperties {
  const style: Record<string, string> = {};
  for (const key of GE_THEME_KEYS) {
    style[`--th-${key}`] = theme.colors[key];
  }
  return style as CSSProperties;
}

export function isTrustedGalaxyThemeOrigin(origin: string, currentHref: string): boolean {
  if (!origin || origin === "null") return false;
  try {
    const currentOrigin = new URL(currentHref).origin;
    if (currentOrigin && currentOrigin !== "null" && origin === currentOrigin) {
      return true;
    }
  } catch {
    // Fall through to protocol/host checks.
  }

  try {
    const parsed = new URL(origin);
    if (TRUSTED_CUSTOM_PROTOCOLS.has(parsed.protocol)) {
      return true;
    }
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      if (LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
        return true;
      }
      if (
        parsed.protocol === "https:" &&
        (parsed.hostname.toLowerCase() === "t3code.dev" ||
          parsed.hostname.toLowerCase().endsWith(".t3code.dev"))
      ) {
        return true;
      }
    }
  } catch {
    return false;
  }

  return false;
}

export function isTrustedGalaxyThemeEvent(
  event: Pick<MessageEvent, "origin" | "source">,
  currentHref: string,
  iframe?: Pick<HTMLIFrameElement, "contentWindow" | "src"> | null,
): boolean {
  if (iframe && iframe.contentWindow) {
    if (isTrustedGalaxyFrameEvent(event, iframe, currentHref)) {
      return true;
    }
    if (event.source !== iframe.contentWindow) {
      return false;
    }
  }
  return isTrustedGalaxyThemeOrigin(event.origin, currentHref);
}

function handleStorage(event: StorageEvent) {
  if (
    event.key !== null &&
    event.key !== GE_THEME_STORAGE_KEY &&
    event.key !== GE_THEME_SNAPSHOT_STORAGE_KEY
  ) {
    return;
  }
  currentTheme = readStoredGalaxyTheme(
    event.key === GE_THEME_STORAGE_KEY ? event.newValue : undefined,
  );
  for (const listener of themeChangeListeners) listener();
}

function subscribeTheme(listener: () => void) {
  if (themeChangeListeners.size === 0) window.addEventListener("storage", handleStorage);
  themeChangeListeners.add(listener);
  return () => {
    themeChangeListeners.delete(listener);
    if (themeChangeListeners.size === 0) window.removeEventListener("storage", handleStorage);
  };
}

function readTheme(): GalaxyTheme {
  if (currentTheme === undefined) {
    currentTheme = readStoredGalaxyTheme();
  }
  return currentTheme;
}

export function useGalaxyTheme(): GalaxyTheme {
  return useSyncExternalStore(subscribeTheme, readTheme, () => DEFAULT_THEME);
}
