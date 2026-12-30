export interface BoardFeature {
  readonly id: string;
  readonly title: string;
  readonly order: number;
}

export function registerFeatures<T extends BoardFeature>(features: readonly T[]): readonly T[] {
  const ids = new Set<string>();
  for (const { id, title, order } of features) {
    if (!/^[a-z][a-z0-9-]{0,47}$/.test(id) || !title.trim() || !Number.isSafeInteger(order))
      throw new Error("Invalid board feature");
    if (ids.has(id)) throw new Error("Duplicate board feature: " + id);
    ids.add(id);
  }
  return features.toSorted((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

export interface BoardCommand {
  readonly requestId: string;
  readonly feature: string;
  readonly operation: string;
  readonly input: unknown;
}
