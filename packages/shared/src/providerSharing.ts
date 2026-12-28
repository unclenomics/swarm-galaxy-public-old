import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import type {
  ProviderSharing,
  SetSharedProviderOff,
  SharedProvider,
  SharedProviders,
  ShareOwnProvider,
} from "@t3tools/contracts/providerSharing";
import {
  providerInstanceConfigEnabledFlag,
  resolveProviderInstanceEnabled,
  type ServerSettings,
} from "@t3tools/contracts/settings";

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type Stamped<T> = { readonly value: T; readonly at: number; readonly by: string };

/**
 * Not shared: a registry agent is a program installed per machine, and the retired Grok driver
 * can never be on.
 */
const UNSHARED_DRIVERS: ReadonlySet<string> = new Set(["acpRegistry", "grok"]);
/** On without an entry in settings, so shared even while nothing about them was changed. */
const ALWAYS_PRESENT = ["codex", "claudeAgent"].map((id) => ProviderInstanceId.make(id));

const isShareable = (instance: ProviderInstanceConfig) => !UNSHARED_DRIVERS.has(instance.driver);

const isDefaultInstance = (id: ProviderInstanceId, driver: ProviderDriverKind) =>
  id === defaultInstanceIdForDriver(driver);

/** The instance as it works here: a built-in default exists without an entry. */
const instanceAt = (
  settings: ServerSettings,
  id: ProviderInstanceId,
  driver: ProviderDriverKind,
): ProviderInstanceConfig | undefined =>
  settings.providerInstances[id] ?? (isDefaultInstance(id, driver) ? { driver } : undefined);

const configRecord = (instance: ProviderInstanceConfig): Record<string, unknown> =>
  typeof instance.config === "object" && instance.config !== null
    ? (instance.config as Record<string, unknown>)
    : {};

const customModelsOf = (instance: ProviderInstanceConfig): ReadonlyArray<unknown> => {
  const { customModels } = configRecord(instance);
  return Array.isArray(customModels) ? customModels : [];
};

/** Same content in the same order, as settings read back from disk are. */
export const sameSharing = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const sorted = (values: ReadonlyArray<string>) => [...values].sort();

const SHARED_CONFIG_KEYS: ReadonlySet<string> = new Set([
  "customModels",
  "allowedProviders",
  "enabled",
]);

/** Nothing in it is this machine's own, as in the copy sharing adds where a provider is missing. */
const isBareCopy = (id: ProviderInstanceId, instance: ProviderInstanceConfig) =>
  !isDefaultInstance(id, instance.driver) &&
  (instance.environment ?? []).length === 0 &&
  instance.usageAccess === undefined &&
  Object.keys(configRecord(instance)).every((key) => SHARED_CONFIG_KEYS.has(key));

/** What this machine's instance says about each shared value. */
const localValues = (
  settings: ServerSettings,
  id: ProviderInstanceId,
  instance: ProviderInstanceConfig,
) => {
  const models = settings.providerModelPreferences?.[id];
  return {
    name: instance.displayName ?? null,
    color: instance.accentColor ?? null,
    enabled: resolveProviderInstanceEnabled(instance),
    hiddenModels: models?.hiddenModels ?? [],
    modelOrder: models?.modelOrder ?? [],
    customModels: customModelsOf(instance),
  };
};

/** Later than the change it replaces even when this machine's clock is behind. */
const restamp = <T>(previous: Stamped<T>, value: T, self: string, now: number): Stamped<T> => ({
  value,
  at: Math.max(now, previous.at + 1),
  by: self,
});

const newShared = (
  settings: ServerSettings,
  id: ProviderInstanceId,
  instance: ProviderInstanceConfig,
  self: string,
  now: number,
): SharedProvider => {
  const values = localValues(settings, id, instance);
  const stamp = <T>(value: T): Stamped<T> => ({ value, at: now, by: self });
  const allowed = configRecord(instance).allowedProviders;
  return {
    driver: instance.driver,
    name: stamp(values.name),
    color: stamp(values.color),
    enabled: stamp(values.enabled),
    hiddenModels: stamp(values.hiddenModels),
    modelOrder: stamp(values.modelOrder),
    customModels: stamp(values.customModels),
    offOn: stamp([]),
    ...(Array.isArray(allowed) && allowed.length > 0
      ? { allowedProviders: allowed.filter((entry) => typeof entry === "string") }
      : {}),
  };
};

const normalizedName = (name: string | null | undefined) =>
  (name ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** This machine's instance of a shared provider it has no mapping for: same id, else same name. */
const findInstance = (
  settings: ServerSettings,
  key: ProviderInstanceId,
  shared: SharedProvider,
  taken: ReadonlySet<string>,
): ProviderInstanceId | undefined => {
  const exact = instanceAt(settings, key, shared.driver);
  if (exact?.driver === shared.driver && !taken.has(key)) return key;
  const name = normalizedName(shared.name.value);
  if (name === "") return undefined;
  return Object.entries(settings.providerInstances)
    .map(([id, instance]) => ({ id: ProviderInstanceId.make(id), instance }))
    .find(
      ({ id, instance }) =>
        !taken.has(id) &&
        instance.driver === shared.driver &&
        normalizedName(instance.displayName) === name,
    )?.id;
};

const unusedId = (settings: ServerSettings, wanted: ProviderInstanceId): ProviderInstanceId => {
  for (let suffix = 2, id: string = wanted; ; suffix += 1) {
    if (!Object.hasOwn(settings.providerInstances, id)) return ProviderInstanceId.make(id);
    id = `${wanted}_${suffix}`;
  }
};

const withSharing = (settings: ServerSettings, providerSharing: ProviderSharing): ServerSettings =>
  sameSharing(settings.providerSharing, providerSharing)
    ? settings
    : { ...settings, providerSharing };

/**
 * Puts the shared list onto this machine's instances. Sign-ins, variables and paths in them are
 * left as they are, and a provider this machine lacks is added without any.
 */
function applyShared(settings: ServerSettings): ServerSettings {
  const { self, providers } = settings.providerSharing;
  if (self === null) return settings;
  const local: Record<string, ProviderInstanceId> = { ...settings.providerSharing.local };
  const instances: Record<string, ProviderInstanceConfig> = { ...settings.providerInstances };
  const models = { ...settings.providerModelPreferences };
  const taken = new Set<string>([...Object.values(local), ...settings.providerSharing.own]);
  for (const [rawKey, shared] of Object.entries(providers)) {
    const key = ProviderInstanceId.make(rawKey);
    const off = shared.offOn.value.includes(self);
    let id = local[key] ?? findInstance(settings, key, shared, taken);
    if (id === undefined) {
      // Removed or never wanted here: adding it back would undo that.
      if (off) continue;
      id = unusedId({ ...settings, providerInstances: instances }, key);
      instances[id] = {
        driver: shared.driver,
        ...(shared.allowedProviders === undefined
          ? {}
          : { config: { allowedProviders: shared.allowedProviders } }),
      };
    }
    local[key] = id;
    taken.add(id);
    const current = instances[id] ?? { driver: shared.driver };
    const next: Mutable<ProviderInstanceConfig> = { ...current };
    if (shared.name.value === null) delete next.displayName;
    else next.displayName = shared.name.value;
    if (shared.color.value === null) delete next.accentColor;
    else next.accentColor = shared.color.value;
    const enabled = shared.enabled.value && !off;
    if (resolveProviderInstanceEnabled(next) !== enabled) {
      next.enabled = enabled;
      if (enabled && providerInstanceConfigEnabledFlag(next.config) === false) {
        next.config = { ...configRecord(next), enabled: true };
      }
    }
    if (!sameSharing(customModelsOf(next), shared.customModels.value)) {
      next.config = { ...configRecord(next), customModels: shared.customModels.value };
    }
    if (!sameSharing(current, next)) instances[id] = next;
    const { hiddenModels, modelOrder } = shared;
    const had = models[id];
    if (
      !sameSharing(had?.hiddenModels ?? [], hiddenModels.value) ||
      !sameSharing(had?.modelOrder ?? [], modelOrder.value)
    ) {
      models[id] = { hiddenModels: hiddenModels.value, modelOrder: modelOrder.value };
    }
  }
  const applied = withSharing(settings, { ...settings.providerSharing, local });
  return sameSharing(applied.providerInstances, instances) &&
    sameSharing(applied.providerModelPreferences ?? {}, models)
    ? applied
    : {
        ...applied,
        providerInstances: instances,
        providerModelPreferences: models,
      };
}

/**
 * Takes what changed on this machine since the shared list was last put onto it. Both are saved
 * together, so any difference between them is a change made here.
 */
export function absorbProviderChanges(settings: ServerSettings, now: number): ServerSettings {
  const { self } = settings.providerSharing;
  if (self === null) return settings;
  const providers: Record<string, SharedProvider> = { ...settings.providerSharing.providers };
  const local: Record<string, ProviderInstanceId> = { ...settings.providerSharing.local };
  for (const [key, id] of Object.entries(local)) {
    const shared = providers[key];
    if (shared === undefined) continue;
    const instance = instanceAt(settings, id, shared.driver);
    const off = shared.offOn.value.includes(self);
    if (instance === undefined) {
      // Removed here. The others keep theirs, with its sign-in.
      delete local[key];
      if (!off) {
        providers[key] = {
          ...shared,
          offOn: restamp(shared.offOn, [...shared.offOn.value, self], self, now),
        };
      }
      continue;
    }
    const values = localValues(settings, id, instance);
    const next: Mutable<SharedProvider> = { ...shared };
    if (values.name !== shared.name.value) next.name = restamp(shared.name, values.name, self, now);
    if (values.color !== shared.color.value) {
      next.color = restamp(shared.color, values.color, self, now);
    }
    if (values.enabled !== (shared.enabled.value && !off)) {
      if (values.enabled && off) {
        next.offOn = restamp(
          shared.offOn,
          shared.offOn.value.filter((entry) => entry !== self),
          self,
          now,
        );
      }
      if (values.enabled !== shared.enabled.value) {
        next.enabled = restamp(shared.enabled, values.enabled, self, now);
      }
    }
    if (!sameSharing(sorted(values.hiddenModels), sorted(shared.hiddenModels.value))) {
      next.hiddenModels = restamp(shared.hiddenModels, values.hiddenModels, self, now);
    }
    if (!sameSharing(values.modelOrder, shared.modelOrder.value)) {
      next.modelOrder = restamp(shared.modelOrder, values.modelOrder, self, now);
    }
    if (!sameSharing(values.customModels, shared.customModels.value)) {
      next.customModels = restamp(shared.customModels, values.customModels, self, now);
    }
    providers[key] = next;
  }
  const known = new Set<string>([...Object.values(local), ...settings.providerSharing.own]);
  for (const [rawId, instance] of Object.entries(settings.providerInstances)) {
    if (known.has(rawId) || !isShareable(instance)) continue;
    const id = ProviderInstanceId.make(rawId);
    const taken = providers[id];
    if (taken !== undefined && taken.driver === instance.driver && local[id] === undefined) {
      // Added back after it was removed here.
      local[id] = id;
      const fresh = newShared(settings, id, instance, self, now);
      providers[id] = {
        ...taken,
        name: restamp(taken.name, fresh.name.value, self, now),
        color: restamp(taken.color, fresh.color.value, self, now),
        ...(fresh.enabled.value
          ? {
              enabled: restamp(taken.enabled, true, self, now),
              offOn: restamp(
                taken.offOn,
                taken.offOn.value.filter((entry) => entry !== self),
                self,
                now,
              ),
            }
          : {}),
      };
      continue;
    }
    const key =
      taken === undefined ? id : ProviderInstanceId.make(`${id.slice(0, 48)}_${self.slice(0, 8)}`);
    if (providers[key] !== undefined) continue;
    local[key] = id;
    providers[key] = newShared(settings, id, instance, self, now);
  }
  return applyShared(withSharing(settings, { ...settings.providerSharing, providers, local }));
}

/** Starts the shared list from this machine's own providers. */
export function startProviderSharing(
  settings: ServerSettings,
  self: EnvironmentId,
  now: number,
): ServerSettings {
  if (settings.providerSharing.self !== null) return absorbProviderChanges(settings, now);
  const providers: Record<string, SharedProvider> = {};
  const local: Record<string, ProviderInstanceId> = {};
  const add = (id: ProviderInstanceId, instance: ProviderInstanceConfig) => {
    if (!isShareable(instance)) return;
    providers[id] = newShared(settings, id, instance, self, now);
    local[id] = id;
  };
  for (const [id, instance] of Object.entries(settings.providerInstances)) {
    add(ProviderInstanceId.make(id), instance);
  }
  for (const id of ALWAYS_PRESENT) {
    if (providers[id] === undefined) add(id, { driver: ProviderDriverKind.make(id) });
  }
  return withSharing(settings, { ...settings.providerSharing, self, providers, local });
}

const newest = <T>(a: Stamped<T>, b: Stamped<T>): Stamped<T> =>
  b.at > a.at || (b.at === a.at && b.by > a.by) ? b : a;

function mergeShared(ours: SharedProviders, theirs: SharedProviders): SharedProviders {
  const merged: Record<string, SharedProvider> = { ...ours };
  for (const [key, their] of Object.entries(theirs)) {
    const our = merged[key];
    if (our === undefined) {
      merged[key] = their;
      continue;
    }
    if (our.driver !== their.driver) continue;
    merged[key] = {
      ...our,
      name: newest(our.name, their.name),
      color: newest(our.color, their.color),
      enabled: newest(our.enabled, their.enabled),
      hiddenModels: newest(our.hiddenModels, their.hiddenModels),
      modelOrder: newest(our.modelOrder, their.modelOrder),
      customModels: newest(our.customModels, their.customModels),
      offOn: newest(our.offOn, their.offOn),
    };
  }
  return merged;
}

/**
 * Takes another machine's list. A machine that never shared before adopts it: its matching
 * instances take the shared values, except one switched off by hand, which stays off here, and
 * instances that match nothing stay its own.
 */
export function mergeSharedProviders(
  settings: ServerSettings,
  self: EnvironmentId,
  theirs: SharedProviders,
  now: number,
): ServerSettings {
  if (settings.providerSharing.self !== null) {
    const current = absorbProviderChanges(settings, now);
    const providers = mergeShared(current.providerSharing.providers, theirs);
    return applyShared(withSharing(current, { ...current.providerSharing, providers }));
  }
  const local: Record<string, ProviderInstanceId> = {};
  const providers: Record<string, SharedProvider> = { ...theirs };
  const taken = new Set<string>();
  // Same ids first, so a name can never claim an instance that another entry names outright.
  const keys = Object.keys(theirs).map((key) => ProviderInstanceId.make(key));
  const named = keys.filter((key) => settings.providerInstances[key] === undefined);
  for (const key of [...keys.filter((key) => !named.includes(key)), ...named]) {
    const shared = providers[key];
    const id = shared && findInstance(settings, key, shared, taken);
    if (shared === undefined || id === undefined) continue;
    local[key] = id;
    taken.add(id);
    const instance = settings.providerInstances[id];
    const switchedOff =
      instance !== undefined &&
      (instance.enabled === false || providerInstanceConfigEnabledFlag(instance.config) === false);
    if (switchedOff && shared.enabled.value && !shared.offOn.value.includes(self)) {
      providers[key] = {
        ...shared,
        offOn: restamp(shared.offOn, [...shared.offOn.value, self], self, now),
      };
    }
  }
  const own = Object.entries(settings.providerInstances)
    .filter(([id, instance]) => !taken.has(id) && isShareable(instance))
    .map(([id]) => ProviderInstanceId.make(id));
  return applyShared(
    withSharing(settings, { ...settings.providerSharing, self, providers, local, own }),
  );
}

export function setSharedProviderOff(
  settings: ServerSettings,
  { provider, environmentId, off }: SetSharedProviderOff,
  now: number,
): ServerSettings {
  const current = absorbProviderChanges(settings, now);
  const { self, providers } = current.providerSharing;
  const shared = providers[provider];
  if (self === null || shared === undefined) return current;
  const others = shared.offOn.value.filter((entry) => entry !== environmentId);
  return applyShared(
    withSharing(current, {
      ...current.providerSharing,
      providers: {
        ...providers,
        [provider]: {
          ...shared,
          offOn: restamp(shared.offOn, off ? [...others, environmentId] : others, self, now),
        },
      },
    }),
  );
}

export function shareOwnProvider(
  settings: ServerSettings,
  { instanceId, as }: ShareOwnProvider,
  now: number,
): ServerSettings {
  const current = absorbProviderChanges(settings, now);
  const sharing = current.providerSharing;
  if (!sharing.own.includes(instanceId)) return current;
  const own = sharing.own.filter((id) => id !== instanceId);
  if (as === null) {
    return absorbProviderChanges(withSharing(current, { ...sharing, own }), now);
  }
  const instance = current.providerInstances[instanceId];
  if (instance === undefined || sharing.providers[as]?.driver !== instance.driver) return current;
  const replaced = sharing.local[as];
  const copy = replaced === undefined ? undefined : current.providerInstances[replaced];
  const local = { ...sharing.local, [as]: instanceId };
  if (replaced === undefined || copy === undefined || !isBareCopy(replaced, copy)) {
    return applyShared(
      withSharing(current, {
        ...sharing,
        own: replaced === undefined ? own : [...own, replaced],
        local,
      }),
    );
  }
  // Keeping the empty copy would leave two providers with one name.
  const { [replaced]: _copy, ...providerInstances } = current.providerInstances;
  const { [replaced]: _models, ...providerModelPreferences } =
    current.providerModelPreferences ?? {};
  return applyShared(
    withSharing(
      { ...current, providerInstances, providerModelPreferences },
      { ...sharing, own, local },
    ),
  );
}
