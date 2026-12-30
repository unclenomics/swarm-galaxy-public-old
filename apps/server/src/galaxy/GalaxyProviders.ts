// oxlint-disable-next-line effecttsgo/node-builtin-import -- synchronous HMAC-SHA256 verification and timing-safe comparison for signed provider updates
import * as NodeCrypto from "node:crypto";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

export type GalaxyProviderStatus = "connected" | "not_connected" | "needs_attention";

export interface GalaxyProviderItem {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly icon: string;
  readonly summary: string;
  readonly status: GalaxyProviderStatus;
  readonly statusLabel: string;
  readonly detail: string;
  readonly connectedAt: number | null;
  readonly updatedAt: number | null;
}

export interface GalaxyProvidersSnapshot {
  readonly revision: number;
  readonly updatedAt: number;
  readonly providers: readonly GalaxyProviderItem[];
}

export interface SignedProviderUpdateInstruction {
  readonly owner: string;
  readonly change_id: string;
  readonly kind: "provider_update";
  readonly payload: GalaxyProvidersSnapshot;
  readonly created_at: number;
  readonly signature: string;
}

export type SyncProvidersResult =
  | { readonly ok: true; readonly snapshot: GalaxyProvidersSnapshot }
  | { readonly ok: false; readonly httpStatus: number; readonly error: string };

const PROVIDER_ID_RE = /^[a-z][a-z0-9_-]{1,47}$/;

const VALID_STATUSES: ReadonlySet<string> = new Set([
  "connected",
  "not_connected",
  "needs_attention",
]);

const STATUS_LABELS: Record<GalaxyProviderStatus, string> = {
  connected: "Connected",
  not_connected: "Not connected",
  needs_attention: "Needs attention",
};

const FORBIDDEN_SECRET_KEY_PARTS = [
  "secret",
  "token",
  "password",
  "passphrase",
  "credential",
  "api_key",
  "apikey",
  "access_key",
  "private_key",
  "signing_key",
  "authorization",
  "cookie",
  "bearer",
] as const;

const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bASIA[0-9A-Z]{16}\b/,
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bbearer\s+[A-Za-z0-9._~+/=-]{16,}/i,
];

const JsonUnknownCodec = Schema.fromJsonString(Schema.Unknown);
const decodeJsonUnknown = Schema.decodeEffect(JsonUnknownCodec);
const encodeJsonUnknown = Schema.encodeEffect(JsonUnknownCodec);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function findSecretViolation(value: unknown, path = "payload"): string | null {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = findSecretViolation(value[i], `${path}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  if (isRecord(value)) {
    for (const [key, entry] of Object.entries(value)) {
      const low = key.toLowerCase();
      if (low === "key" || FORBIDDEN_SECRET_KEY_PARTS.some((part) => low.includes(part))) {
        return `Secret-like field "${key}" is forbidden at ${path}.`;
      }
      const hit = findSecretViolation(entry, `${path}.${key}`);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof value === "string") {
    for (const pattern of SECRET_VALUE_PATTERNS) {
      if (pattern.test(value)) {
        return `Secret-like value is forbidden at ${path}.`;
      }
    }
  }
  return null;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function signProviderInstruction(
  signingKey: string,
  instruction: Omit<SignedProviderUpdateInstruction, "signature">,
): string {
  const canonical = canonicalJson({
    owner: instruction.owner,
    change_id: instruction.change_id,
    kind: instruction.kind,
    payload: instruction.payload,
    created_at: Math.trunc(instruction.created_at),
  });
  return NodeCrypto.createHmac("sha256", signingKey).update(canonical, "utf8").digest("hex");
}

export function verifySignedProviderInstruction(
  signingKey: string,
  raw: unknown,
  expectedOwner?: string,
):
  | { readonly ok: true; readonly payload: unknown }
  | { readonly ok: false; readonly error: string } {
  if (!isRecord(raw)) {
    return { ok: false, error: "Instruction must be a JSON object." };
  }
  const owner = typeof raw.owner === "string" ? raw.owner : "";
  const changeId = typeof raw.change_id === "string" ? raw.change_id : "";
  const kind = raw.kind;
  const createdAt = typeof raw.created_at === "number" ? raw.created_at : Number.NaN;
  const signature = typeof raw.signature === "string" ? raw.signature : "";
  if (
    !owner ||
    !changeId ||
    kind !== "provider_update" ||
    !Number.isFinite(createdAt) ||
    !signature
  ) {
    return { ok: false, error: "Malformed provider_update instruction." };
  }
  if (expectedOwner && owner !== expectedOwner) {
    return { ok: false, error: "Refused: instruction is for another account." };
  }
  const expectedSig = signProviderInstruction(signingKey, {
    owner,
    change_id: changeId,
    kind: "provider_update",
    payload: raw.payload as GalaxyProvidersSnapshot,
    created_at: Math.trunc(createdAt),
  });
  const actualBuf = Buffer.from(signature, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (
    actualBuf.length !== expectedBuf.length ||
    !NodeCrypto.timingSafeEqual(actualBuf, expectedBuf)
  ) {
    return { ok: false, error: "Refused: invalid instruction signature." };
  }
  return { ok: true, payload: raw.payload };
}

export function sanitizeGalaxyProvidersSnapshot(
  raw: unknown,
):
  | { readonly ok: true; readonly snapshot: GalaxyProvidersSnapshot }
  | { readonly ok: false; readonly error: string } {
  if (!isRecord(raw)) {
    return { ok: false, error: "Providers snapshot must be an object." };
  }
  const secretHit = findSecretViolation(raw, "snapshot");
  if (secretHit) {
    return { ok: false, error: secretHit };
  }
  const rawProviders = raw.providers;
  if (!Array.isArray(rawProviders) || rawProviders.length > 100) {
    return { ok: false, error: "Providers snapshot must include a providers list." };
  }
  const revision =
    typeof raw.revision === "number" && Number.isInteger(raw.revision) && raw.revision >= 0
      ? raw.revision
      : 0;
  const updatedAt =
    typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) && raw.updatedAt >= 0
      ? Math.trunc(raw.updatedAt)
      : 0;

  const seen = new Set<string>();
  const providers: GalaxyProviderItem[] = [];
  for (const item of rawProviders) {
    if (!isRecord(item)) {
      return { ok: false, error: "Each provider entry must be an object." };
    }
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const name = typeof item.name === "string" ? item.name.trim() : "";
    const category = typeof item.category === "string" ? item.category.trim() : "general";
    const icon = typeof item.icon === "string" ? item.icon.trim() : id;
    const summary = typeof item.summary === "string" ? item.summary.trim().slice(0, 300) : "";
    const statusRaw = typeof item.status === "string" ? item.status.trim() : "";
    const detail = typeof item.detail === "string" ? item.detail.trim().slice(0, 240) : "";
    if (!PROVIDER_ID_RE.test(id) || !name || name.length > 80 || !VALID_STATUSES.has(statusRaw)) {
      return { ok: false, error: `Invalid provider entry for "${id || "unknown"}".` };
    }
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const status = statusRaw as GalaxyProviderStatus;
    const connectedAt =
      typeof item.connectedAt === "number" &&
      Number.isFinite(item.connectedAt) &&
      item.connectedAt >= 0
        ? Math.trunc(item.connectedAt)
        : null;
    const itemUpdatedAt =
      typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt) && item.updatedAt >= 0
        ? Math.trunc(item.updatedAt)
        : null;
    providers.push({
      id,
      name,
      category: category.slice(0, 40) || "general",
      icon: icon.slice(0, 40) || id,
      summary,
      status,
      statusLabel: STATUS_LABELS[status],
      detail,
      connectedAt,
      updatedAt: itemUpdatedAt,
    });
  }

  return {
    ok: true,
    snapshot: {
      revision,
      updatedAt,
      providers,
    },
  };
}

export const EMPTY_PROVIDERS_SNAPSHOT: GalaxyProvidersSnapshot = {
  revision: 0,
  updatedAt: 0,
  providers: [],
};

const PROVIDERS_FILENAME = "galaxy-providers.json";

export const readGalaxyProvidersSnapshot = Effect.fn("readGalaxyProvidersSnapshot")(function* (
  stateDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.join(stateDir, PROVIDERS_FILENAME);
  const text = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
  if (!text.trim()) {
    return EMPTY_PROVIDERS_SNAPSHOT;
  }
  const decoded = yield* decodeJsonUnknown(text).pipe(Effect.option);
  if (decoded._tag === "None") {
    return EMPTY_PROVIDERS_SNAPSHOT;
  }
  const sanitized = sanitizeGalaxyProvidersSnapshot(decoded.value);
  return sanitized.ok ? sanitized.snapshot : EMPTY_PROVIDERS_SNAPSHOT;
});

export const writeGalaxyProvidersSnapshot = Effect.fn("writeGalaxyProvidersSnapshot")(function* (
  stateDir: string,
  raw: unknown,
): Effect.fn.Return<SyncProvidersResult, never, FileSystem.FileSystem | Path.Path> {
  const sanitized = sanitizeGalaxyProvidersSnapshot(raw);
  if (!sanitized.ok) {
    return { ok: false, httpStatus: 400, error: sanitized.error };
  }
  const current = yield* readGalaxyProvidersSnapshot(stateDir);
  const next = sanitized.snapshot;
  if (next.revision > 0 && current.revision > 0 && next.revision < current.revision) {
    return { ok: true, snapshot: current };
  }
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.join(stateDir, PROVIDERS_FILENAME);
  const tempPath = `${filePath}.${NodeCrypto.randomBytes(6).toString("hex")}.tmp`;
  yield* fs
    .makeDirectory(stateDir, { recursive: true })
    .pipe(Effect.orElseSucceed(() => undefined));
  const encoded = yield* encodeJsonUnknown(next).pipe(Effect.orElseSucceed(() => ""));
  if (!encoded) {
    return { ok: false, httpStatus: 500, error: "Could not serialize providers snapshot." };
  }
  const writeResult = yield* fs.writeFileString(tempPath, `${encoded}\n`).pipe(
    Effect.flatMap(() => fs.rename(tempPath, filePath)),
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  if (!writeResult) {
    yield* fs.remove(tempPath).pipe(Effect.orElseSucceed(() => undefined));
    return { ok: false, httpStatus: 500, error: "Could not persist providers snapshot." };
  }
  return { ok: true, snapshot: next };
});
