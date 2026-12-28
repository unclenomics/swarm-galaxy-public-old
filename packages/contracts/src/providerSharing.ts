import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { EnvironmentId } from "./baseSchemas.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";

/** A shared value with when and where it was last changed. The latest change wins. */
const stamped = <S extends Schema.Top>(value: S) =>
  Schema.Struct({ value, at: Schema.Number, by: Schema.String });

/**
 * One provider as every linked machine knows it. Only what is safe and useful everywhere: never a
 * sign-in, an environment variable or a path, which stay in each machine's own instance.
 */
export const SharedProvider = Schema.Struct({
  driver: ProviderDriverKind,
  name: stamped(Schema.NullOr(Schema.String)),
  color: stamped(Schema.NullOr(Schema.String)),
  enabled: stamped(Schema.Boolean),
  hiddenModels: stamped(Schema.Array(Schema.String)),
  modelOrder: stamped(Schema.Array(Schema.String)),
  /** Models added by hand, as the driver's config holds them. */
  customModels: stamped(Schema.Array(Schema.Unknown)),
  /** Machines that keep this provider off whatever `enabled` says. */
  offOn: stamped(Schema.Array(EnvironmentId)),
  /** The upstream services an OpenCode instance offers, given to a machine that has none yet. */
  allowedProviders: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type SharedProvider = typeof SharedProvider.Type;

/** Keyed by the instance id the provider had on the machine that first shared it. */
export const SharedProviders = Schema.Record(ProviderInstanceId, SharedProvider);
export type SharedProviders = typeof SharedProviders.Type;

const SharingMachine = Schema.Struct({ environmentId: EnvironmentId, label: Schema.String });

export const ProviderSharingMachine = Schema.Struct({
  label: Schema.String,
  /** `outdated` runs a version that cannot share providers yet. */
  state: Schema.Literals(["synced", "waiting", "outdated"]),
  /** When it last had everything, in epoch milliseconds. */
  syncedAt: Schema.NullOr(Schema.Number),
});
export type ProviderSharingMachine = typeof ProviderSharingMachine.Type;

/** This machine's copy of the shared provider list and how it maps onto its own instances. */
export const ProviderSharing = Schema.Struct({
  /** Null until this machine shares its providers with another. */
  self: Schema.NullOr(EnvironmentId).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  providers: SharedProviders.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  /** Each shared provider's instance here. Machines gave the same service different ids. */
  local: Schema.Record(ProviderInstanceId, ProviderInstanceId).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  /** Instances that were here before sharing and matched nothing, so stay this machine's own. */
  own: Schema.Array(ProviderInstanceId).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** The machine that keeps this one in step. */
  hub: Schema.NullOr(SharingMachine).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  /** The machines this one keeps in step. */
  machines: Schema.Record(EnvironmentId, ProviderSharingMachine).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
});
export type ProviderSharing = typeof ProviderSharing.Type;

/** Keeps one shared provider off, or stops keeping it off, on one machine. */
export const SetSharedProviderOff = Schema.Struct({
  provider: ProviderInstanceId,
  environmentId: EnvironmentId,
  off: Schema.Boolean,
});
export type SetSharedProviderOff = typeof SetSharedProviderOff.Type;

/** Shares an instance of this machine's own: as an existing shared provider, or as a new one. */
export const ShareOwnProvider = Schema.Struct({
  instanceId: ProviderInstanceId,
  as: Schema.NullOr(ProviderInstanceId),
});
export type ShareOwnProvider = typeof ShareOwnProvider.Type;

/** Where a full-access link exchanges the shared provider list, signed in with its own session. */
export const PEER_LINK_PROVIDERS_ROUTE = "/api/links/providers";

export const ProviderSharingExchange = Schema.Struct({
  from: SharingMachine,
  providers: SharedProviders,
});
export type ProviderSharingExchange = typeof ProviderSharingExchange.Type;
