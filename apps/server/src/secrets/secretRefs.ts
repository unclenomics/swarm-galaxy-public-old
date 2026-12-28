// How an entered secret is named and encoded in the server's secret store. A name is a keyed hash
// of what asked for the value, so nothing about the thread or the question shows in it.
import { SecretRef } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Mac from "effect/crypto/Mac";
import * as Hex from "effect/encoding/Hex";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";

export const SECRET_REF_PREFIX = "secret-ref:";
export const SECRET_REF_TTL_MS = 24 * 60 * 60 * 1000;
export const storeName = (ref: SecretRef) =>
  `secret-request-${ref.slice(SECRET_REF_PREFIX.length)}`;

const StoredSecret = Schema.fromJsonString(
  Schema.Struct({ projectId: Schema.String, value: Schema.String, savedAt: Schema.Number }),
);
export const encodeStored = Schema.encodeEffect(StoredSecret);
export const decodeStored = Schema.decodeUnknownOption(StoredSecret);

/** Derives the ref that `parts` names: a thread, then what in it asked. */
export const makeRefFor = Effect.gen(function* () {
  const store = yield* ServerSecretStore.ServerSecretStore;
  const mac = yield* Mac.Mac;
  // Keyed by the salt's hex text, as refs saved by earlier versions were.
  const refKey = yield* Mac.key(
    Mac.hmacSha256,
    new TextEncoder().encode(
      Hex.encode(yield* store.getOrCreateRandom("secret-request-salt", 32).pipe(Effect.orDie)),
    ),
  ).pipe(Effect.orDie);
  return (...parts: ReadonlyArray<string>) =>
    mac.sign(refKey, new TextEncoder().encode(parts.join("\u0000"))).pipe(
      Effect.orDie,
      Effect.map((tag) => SecretRef.make(`${SECRET_REF_PREFIX}${Hex.encode(tag).slice(0, 32)}`)),
    );
});
