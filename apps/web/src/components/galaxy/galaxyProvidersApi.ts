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

export const EMPTY_GALAXY_PROVIDERS: GalaxyProvidersSnapshot = {
  revision: 0,
  updatedAt: 0,
  providers: [],
};

const VALID_STATUSES: ReadonlySet<string> = new Set([
  "connected",
  "not_connected",
  "needs_attention",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseGalaxyProvidersSnapshot(raw: unknown): GalaxyProvidersSnapshot | null {
  if (!isRecord(raw) || !Array.isArray(raw.providers)) {
    return null;
  }
  const revision =
    typeof raw.revision === "number" && Number.isInteger(raw.revision) && raw.revision >= 0
      ? raw.revision
      : 0;
  const updatedAt =
    typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) && raw.updatedAt >= 0
      ? Math.trunc(raw.updatedAt)
      : 0;
  const providers: GalaxyProviderItem[] = [];
  for (const item of raw.providers) {
    if (!isRecord(item)) continue;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const name = typeof item.name === "string" ? item.name.trim() : "";
    const status = typeof item.status === "string" ? item.status.trim() : "";
    if (!id || !name || !VALID_STATUSES.has(status)) continue;
    providers.push({
      id,
      name,
      category: typeof item.category === "string" ? item.category : "general",
      icon: typeof item.icon === "string" ? item.icon : id,
      summary: typeof item.summary === "string" ? item.summary : "",
      status: status as GalaxyProviderStatus,
      statusLabel: typeof item.statusLabel === "string" ? item.statusLabel : "",
      detail: typeof item.detail === "string" ? item.detail : "",
      connectedAt: typeof item.connectedAt === "number" ? item.connectedAt : null,
      updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : null,
    });
  }
  return { revision, updatedAt, providers };
}

export function connectedGalaxyProviders(
  snapshot: GalaxyProvidersSnapshot,
): readonly GalaxyProviderItem[] {
  return snapshot.providers.filter((item) => item.status === "connected");
}

export function needsAttentionGalaxyProviders(
  snapshot: GalaxyProvidersSnapshot,
): readonly GalaxyProviderItem[] {
  return snapshot.providers.filter((item) => item.status === "needs_attention");
}

export async function fetchGalaxyProvidersSnapshot(): Promise<GalaxyProvidersSnapshot | null> {
  try {
    const response = await fetch("/api/galaxy/providers", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!response.ok) return null;
    const data: unknown = await response.json().catch(() => null);
    return parseGalaxyProvidersSnapshot(data);
  } catch {
    return null;
  }
}
