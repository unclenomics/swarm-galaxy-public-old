import * as NodeOS from "node:os";

import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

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

export interface StoredGalaxyAccount {
  readonly siteUrl: string;
  readonly accountId: string;
  readonly accountName: string;
  readonly email: string;
  readonly serverUrl: string;
  readonly deviceId: string;
  readonly deviceName: string;
  readonly token: string;
  readonly signedInAt: string;
}

interface GalaxyAccountFileData {
  readonly version: 1;
  readonly devices: Record<string, StoredGalaxyAccount>;
}

export type GalaxyAccountStatusResponse =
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

export interface GalaxyAccountSignInInput {
  readonly siteUrl: string;
  readonly email: string;
  readonly password: string;
  readonly deviceName?: string;
}

export type GalaxyAccountSignInResult =
  | {
      readonly ok: true;
      readonly status: GalaxyAccountStatusResponse & { readonly signedIn: true };
    }
  | {
      readonly ok: false;
      readonly httpStatus: number;
      readonly error: string;
    };

const DEVICE_KEY_PATTERN = /^[A-Za-z0-9._-]{1,80}$/;

export function normalizeDeviceKey(raw: string | null | undefined, fallback: string): string {
  const trimmed = raw?.trim() ?? "";
  if (DEVICE_KEY_PATTERN.test(trimmed)) {
    return trimmed;
  }
  return DEVICE_KEY_PATTERN.test(fallback) ? fallback : "default";
}

export function normalizeAccountSiteOrigin(raw: string): string | null {
  const value = raw.trim();
  if (!value || value.length > 2048) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username || url.password || url.port === "0") {
    return null;
  }
  const isLoopback =
    url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback)) {
    return null;
  }
  return url.origin;
}

export function defaultAccountDeviceName(): string {
  const host = NodeOS.hostname()
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .trim();
  return host ? host.slice(0, 64) : "Swarm Galaxy app";
}

function toPublicView(
  record: StoredGalaxyAccount,
  offline?: boolean,
): GalaxyAccountStatusResponse & { readonly signedIn: true } {
  return {
    signedIn: true,
    ...(offline ? { offline: true } : {}),
    account: {
      id: record.accountId,
      name: record.accountName,
      email: record.email,
      serverUrl: record.serverUrl,
      siteUrl: record.siteUrl,
    },
    device: {
      id: record.deviceId,
      name: record.deviceName,
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function parseRemoteAccountPayload(
  raw: unknown,
  requireToken: boolean,
): {
  readonly accountId: string;
  readonly accountName: string;
  readonly email: string;
  readonly serverUrl: string;
  readonly deviceId: string;
  readonly deviceName: string;
  readonly token?: string;
} | null {
  if (!isRecord(raw) || !isRecord(raw.account) || !isRecord(raw.device)) {
    return null;
  }
  const accountId = nonEmptyString(raw.account.id);
  const email = nonEmptyString(raw.account.email);
  const accountName = nonEmptyString(raw.account.name) ?? email;
  const serverUrl = nonEmptyString(raw.account.server) ?? "";
  const deviceId = nonEmptyString(raw.device.id);
  const deviceName = nonEmptyString(raw.device.name);
  const token = nonEmptyString(raw.token);
  if (!accountId || !email || !accountName || !deviceId || !deviceName) {
    return null;
  }
  if (requireToken && !token) {
    return null;
  }
  return {
    accountId,
    accountName,
    email,
    serverUrl,
    deviceId,
    deviceName,
    ...(token ? { token } : {}),
  };
}

const emptyFileData = (): GalaxyAccountFileData => ({ version: 1, devices: {} });

const JsonUnknownCodec = Schema.fromJsonString(Schema.Unknown);
const decodeJsonUnknown = Schema.decodeEffect(JsonUnknownCodec);
const encodeJsonUnknown = Schema.encodeEffect(JsonUnknownCodec);

const readAccountFile = Effect.fn("readGalaxyAccountFile")(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.join(stateDir, "galaxy-account.json");
  const text = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
  if (!text) {
    return emptyFileData();
  }
  const decoded = yield* decodeJsonUnknown(text).pipe(Effect.option);
  if (decoded._tag === "Some") {
    const parsed = decoded.value;
    if (isRecord(parsed) && parsed.version === 1 && isRecord(parsed.devices)) {
      const devices: Record<string, StoredGalaxyAccount> = {};
      for (const [key, value] of Object.entries(parsed.devices)) {
        if (
          isRecord(value) &&
          typeof value.siteUrl === "string" &&
          typeof value.accountId === "string" &&
          typeof value.accountName === "string" &&
          typeof value.email === "string" &&
          typeof value.serverUrl === "string" &&
          typeof value.deviceId === "string" &&
          typeof value.deviceName === "string" &&
          typeof value.token === "string" &&
          typeof value.signedInAt === "string"
        ) {
          devices[key] = value as unknown as StoredGalaxyAccount;
        }
      }
      return { version: 1, devices } satisfies GalaxyAccountFileData;
    }
  }
  return emptyFileData();
});

const writeAccountFile = Effect.fn("writeGalaxyAccountFile")(function* (
  stateDir: string,
  data: GalaxyAccountFileData,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const nowMillis = yield* Clock.currentTimeMillis;
  const filePath = path.join(stateDir, "galaxy-account.json");
  const tempPath = `${filePath}.${process.pid}.${nowMillis}.tmp`;
  const encoded = yield* encodeJsonUnknown(data).pipe(Effect.option);
  if (encoded._tag === "None") {
    return;
  }
  yield* fs.makeDirectory(stateDir, { recursive: true }).pipe(Effect.ignore);
  yield* fs
    .writeFileString(tempPath, `${encoded.value}\n`, { mode: 0o600 })
    .pipe(Effect.andThen(fs.rename(tempPath, filePath)), Effect.ignore);
  yield* fs.chmod(filePath, 0o600).pipe(Effect.ignore);
});

export const getGalaxyAccountStatus = Effect.fn("getGalaxyAccountStatus")(function* (
  stateDir: string,
  deviceKey: string,
) {
  const data = yield* readAccountFile(stateDir);
  const record = data.devices[deviceKey];
  if (!record) {
    return { signedIn: false } satisfies GalaxyAccountStatusResponse;
  }

  const client = yield* HttpClient.HttpClient;
  const req = HttpClientRequest.get(`${record.siteUrl}/_private/app/me`).pipe(
    HttpClientRequest.setHeader("authorization", `Bearer ${record.token}`),
    HttpClientRequest.setHeader("accept", "application/json"),
  );

  const response = yield* client.execute(req).pipe(Effect.option);
  if (response._tag === "None") {
    return toPublicView(record, true);
  }

  const res = response.value;
  if (res.status === 401 || res.status === 403) {
    const nextDevices = { ...data.devices };
    delete nextDevices[deviceKey];
    yield* writeAccountFile(stateDir, { version: 1, devices: nextDevices });
    return {
      signedIn: false,
      reason: "device_removed",
      message: "This device was removed from your account. Sign in again.",
      lastSiteUrl: record.siteUrl,
    } satisfies GalaxyAccountStatusResponse;
  }

  if (res.status !== 200) {
    return toPublicView(record, true);
  }

  const body = yield* res.json.pipe(Effect.option);
  const parsed = body._tag === "Some" ? parseRemoteAccountPayload(body.value, false) : null;
  if (!parsed) {
    return toPublicView(record);
  }

  const updated: StoredGalaxyAccount = {
    ...record,
    accountId: parsed.accountId,
    accountName: parsed.accountName,
    email: parsed.email,
    serverUrl: parsed.serverUrl || record.serverUrl,
    deviceId: parsed.deviceId,
    deviceName: parsed.deviceName,
  };
  if (
    updated.accountName !== record.accountName ||
    updated.email !== record.email ||
    updated.deviceName !== record.deviceName ||
    updated.serverUrl !== record.serverUrl
  ) {
    yield* writeAccountFile(stateDir, {
      version: 1,
      devices: { ...data.devices, [deviceKey]: updated },
    });
  }
  return toPublicView(updated);
});

export const signInGalaxyAccount = Effect.fn("signInGalaxyAccount")(function* (
  stateDir: string,
  deviceKey: string,
  input: GalaxyAccountSignInInput,
) {
  const siteOrigin = normalizeAccountSiteOrigin(input.siteUrl);
  if (!siteOrigin) {
    return {
      ok: false,
      httpStatus: 400,
      error: "Enter a valid HTTPS website address.",
    } satisfies GalaxyAccountSignInResult;
  }

  const email = input.email.trim();
  const password = input.password;
  if (!email || !password) {
    return {
      ok: false,
      httpStatus: 400,
      error: "Enter your email address and passphrase.",
    } satisfies GalaxyAccountSignInResult;
  }

  const deviceName = (input.deviceName?.trim() || defaultAccountDeviceName()).slice(0, 64);
  const client = yield* HttpClient.HttpClient;
  const req = HttpClientRequest.post(`${siteOrigin}/_private/app/sign-in`).pipe(
    HttpClientRequest.setHeader("accept", "application/json"),
    HttpClientRequest.bodyJsonUnsafe({ email, password, deviceName }),
  );

  const response = yield* client.execute(req).pipe(Effect.option);
  if (response._tag === "None") {
    return {
      ok: false,
      httpStatus: 502,
      error: "Could not reach the account website. Check the address and try again.",
    } satisfies GalaxyAccountSignInResult;
  }

  const res = response.value;
  const body = yield* res.json.pipe(Effect.option);
  if (res.status !== 200) {
    const remoteError =
      body._tag === "Some" && isRecord(body.value) && typeof body.value.error === "string"
        ? body.value.error
        : res.status === 401
          ? "Check your email and passphrase."
          : "Sign-in failed. Try again.";
    return {
      ok: false,
      httpStatus: res.status >= 400 && res.status < 500 ? res.status : 502,
      error: remoteError,
    } satisfies GalaxyAccountSignInResult;
  }

  const parsed = body._tag === "Some" ? parseRemoteAccountPayload(body.value, true) : null;
  if (!parsed || !parsed.token) {
    return {
      ok: false,
      httpStatus: 502,
      error: "The account website returned an unexpected response.",
    } satisfies GalaxyAccountSignInResult;
  }

  const launch = body._tag === "Some" && isRecord(body.value) ? body.value.launch : null;
  const site = new URL(siteOrigin);
  const ownerHost = parsed.accountId + ".";
  if (!site.hostname.startsWith(ownerHost)) site.hostname = ownerHost + site.hostname;
  if (
    !/^[a-f0-9]{24}$/.test(parsed.accountId) ||
    parsed.serverUrl !== site.origin ||
    typeof launch !== "string" ||
    !/^[A-Za-z0-9_-]{43}$/.test(launch)
  ) {
    return {
      ok: false,
      httpStatus: 502,
      error: "Could not verify the workspace address.",
    } satisfies GalaxyAccountSignInResult;
  }
  const now = yield* DateTime.now;
  const stored: StoredGalaxyAccount = {
    siteUrl: siteOrigin,
    accountId: parsed.accountId,
    accountName: parsed.accountName,
    email: parsed.email,
    serverUrl: parsed.serverUrl,
    deviceId: parsed.deviceId,
    deviceName: parsed.deviceName,
    token: parsed.token,
    signedInAt: DateTime.formatIso(now),
  };
  const data = yield* readAccountFile(stateDir);
  yield* writeAccountFile(stateDir, {
    version: 1,
    devices: { ...data.devices, [deviceKey]: stored },
  });

  return {
    ok: true,
    status: { ...toPublicView(stored), workspaceUrl: site.origin + "/_private/open#" + launch },
  } satisfies GalaxyAccountSignInResult;
});

export const signOutGalaxyAccount = Effect.fn("signOutGalaxyAccount")(function* (
  stateDir: string,
  deviceKey: string,
) {
  const data = yield* readAccountFile(stateDir);
  const existing = data.devices[deviceKey];
  if (existing) {
    const client = yield* HttpClient.HttpClient;
    const req = HttpClientRequest.post(`${existing.siteUrl}/_private/app/sign-out`).pipe(
      HttpClientRequest.setHeader("authorization", `Bearer ${existing.token}`),
      HttpClientRequest.setHeader("accept", "application/json"),
    );
    const response = yield* client.execute(req).pipe(Effect.option);
    if (response._tag === "None" || ![200, 401].includes(response.value.status)) {
      return { signedIn: true } as const;
    }
    const nextDevices = { ...data.devices };
    delete nextDevices[deviceKey];
    yield* writeAccountFile(stateDir, { version: 1, devices: nextDevices });
  }
  return { signedIn: false } satisfies GalaxyAccountStatusResponse;
});
