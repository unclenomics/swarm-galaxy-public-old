import { readDesktopPrimaryBearerToken } from "../../environments/primary/desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "../../environments/primary/target";

export interface GalaxyAccountProfile {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly serverUrl: string;
  readonly siteUrl: string;
}

export interface GalaxyAccountDevice {
  readonly id: string;
  readonly name: string;
}

export type GalaxyAccountStatus =
  | {
      readonly signedIn: true;
      readonly offline?: boolean;
      readonly workspaceUrl?: string;
      readonly account: GalaxyAccountProfile;
      readonly device: GalaxyAccountDevice;
    }
  | {
      readonly signedIn: false;
      readonly reason?: "device_removed";
      readonly message?: string;
      readonly lastSiteUrl?: string;
    };

export interface GalaxyAccountSignInPayload {
  readonly siteUrl: string;
  readonly email: string;
  readonly password: string;
  readonly deviceName?: string;
}

export type GalaxyAccountDevicePlatform =
  | "steam-deck"
  | "windows-desktop"
  | "mac-desktop"
  | "linux-desktop"
  | "desktop"
  | "web";

const DEVICE_KEY_STORAGE_KEY = "swarm-galaxy:account-device-key:v1";
const LAST_SITE_URL_STORAGE_KEY = "swarm-galaxy:account-site-url:v1";

export function getOrCreateAccountDeviceKey(
  storage: Storage | null = typeof window !== "undefined" ? window.localStorage : null,
): string {
  try {
    const existing = storage?.getItem(DEVICE_KEY_STORAGE_KEY)?.trim();
    if (existing && /^[A-Za-z0-9._-]{8,80}$/.test(existing)) {
      return existing;
    }
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    const created = "sg-" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    storage?.setItem(DEVICE_KEY_STORAGE_KEY, created);
    return created;
  } catch {
    return "sg-default";
  }
}

export function readLastAccountSiteUrl(
  storage: Storage | null = typeof window !== "undefined" ? window.localStorage : null,
): string {
  try {
    return storage?.getItem(LAST_SITE_URL_STORAGE_KEY)?.trim() ?? "";
  } catch {
    return "";
  }
}

export function saveLastAccountSiteUrl(
  siteUrl: string,
  storage: Storage | null = typeof window !== "undefined" ? window.localStorage : null,
): void {
  try {
    if (siteUrl.trim()) {
      storage?.setItem(LAST_SITE_URL_STORAGE_KEY, siteUrl.trim());
    }
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

export function detectAccountDevicePlatform(): GalaxyAccountDevicePlatform {
  if (typeof navigator === "undefined") {
    return "web";
  }
  const ua = navigator.userAgent || "";
  if (/SteamOS|Steam Deck/i.test(ua)) return "steam-deck";
  if (typeof window !== "undefined" && window.desktopBridge !== undefined) {
    if (/Windows/i.test(ua)) return "windows-desktop";
    if (/Mac/i.test(ua)) return "mac-desktop";
    if (/Linux/i.test(ua)) return "linux-desktop";
    return "desktop";
  }
  return "web";
}

async function buildAccountRequestInit(
  method: "GET" | "POST",
  body?: unknown,
): Promise<RequestInit> {
  const isBrowserSameOrigin =
    typeof window !== "undefined" &&
    window.desktopBridge === undefined &&
    window.location.origin.startsWith("http") &&
    new URL(resolvePrimaryEnvironmentHttpUrl("/")).origin === window.location.origin;

  const headers: Record<string, string> = { accept: "application/json" };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
  }
  if (!isBrowserSameOrigin) {
    const bearer = await readDesktopPrimaryBearerToken().catch(() => null);
    if (bearer) {
      headers.authorization = `Bearer ${bearer}`;
    }
  }

  return {
    method,
    headers,
    credentials: isBrowserSameOrigin ? "include" : "omit",
    cache: "no-store",
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };
}

export async function fetchGalaxyAccountStatus(): Promise<GalaxyAccountStatus> {
  const deviceKey = getOrCreateAccountDeviceKey();
  const url = resolvePrimaryEnvironmentHttpUrl(
    `/api/galaxy/account?deviceKey=${encodeURIComponent(deviceKey)}`,
  );
  const init = await buildAccountRequestInit("GET");
  const response = await fetch(url, init);
  if (!response.ok) {
    return { signedIn: false };
  }
  const data = (await response.json()) as GalaxyAccountStatus;
  if (data.signedIn && data.account.siteUrl) {
    saveLastAccountSiteUrl(data.account.siteUrl);
  } else if (!data.signedIn && data.lastSiteUrl) {
    saveLastAccountSiteUrl(data.lastSiteUrl);
  }
  return data;
}

export async function submitGalaxyAccountSignIn(
  payload: GalaxyAccountSignInPayload,
): Promise<
  | { readonly ok: true; readonly status: GalaxyAccountStatus & { readonly signedIn: true } }
  | { readonly ok: false; readonly error: string | null }
> {
  const deviceKey = getOrCreateAccountDeviceKey();
  const url = resolvePrimaryEnvironmentHttpUrl("/api/galaxy/account/sign-in");
  const init = await buildAccountRequestInit("POST", {
    deviceKey,
    siteUrl: payload.siteUrl.trim(),
    email: payload.email.trim(),
    password: payload.password,
    ...(payload.deviceName?.trim() ? { deviceName: payload.deviceName.trim() } : {}),
  });
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    return {
      ok: false,
      error: typeof data.error === "string" && data.error ? data.error : null,
    };
  }
  const status = data as unknown as GalaxyAccountStatus & { readonly signedIn: true };
  if (status.account?.siteUrl) {
    saveLastAccountSiteUrl(status.account.siteUrl);
  }
  return { ok: true, status };
}

export async function submitGalaxyAccountSignOut(): Promise<GalaxyAccountStatus> {
  const deviceKey = getOrCreateAccountDeviceKey();
  const url = resolvePrimaryEnvironmentHttpUrl("/api/galaxy/account/sign-out");
  const init = await buildAccountRequestInit("POST", { deviceKey });
  const response = await fetch(url, init);
  if (!response.ok) throw new Error("Sign-out failed");
  return { signedIn: false };
}
