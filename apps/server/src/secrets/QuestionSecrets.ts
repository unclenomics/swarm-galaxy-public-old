// Holds the answer to a question an agent marked as a secret, from the moment the person sends it
// until the agent that asked reads it. Orchestration carries only a marker, so the value is never
// in an event, a projection, the effect outbox or a message.
import type { ProjectId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderUserInputAnswers } from "@t3tools/contracts/providerPolicy";
import { isStoredSecretAnswer, SecretRequestError } from "@t3tools/contracts/secretRequest";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import {
  decodeStored,
  encodeStored,
  makeRefFor,
  SECRET_REF_TTL_MS,
  storeName,
} from "./secretRefs.ts";

interface QuestionKey {
  readonly threadId: ThreadId;
  readonly requestId: RuntimeRequestId;
  readonly questionId: string;
  /** The command the value came with. Another app's answer to the same question has its own. */
  readonly attempt: string;
}

export class QuestionSecrets extends Context.Service<
  QuestionSecrets,
  {
    readonly save: (
      input: QuestionKey & { readonly projectId: ProjectId; readonly value: string },
    ) => Effect.Effect<void, SecretRequestError>;
    readonly discard: (input: QuestionKey) => Effect.Effect<void>;
    /** Replaces each marker with the value stored for that question, which it deletes first. */
    readonly deliver: (input: {
      readonly threadId: ThreadId;
      readonly projectId: ProjectId;
      readonly requestId: RuntimeRequestId;
      readonly answers: ProviderUserInputAnswers;
    }) => Effect.Effect<ProviderUserInputAnswers, SecretRequestError>;
  }
>()("t3/secrets/QuestionSecrets") {}

export const make = Effect.gen(function* () {
  const store = yield* ServerSecretStore.ServerSecretStore;
  const refFor = yield* makeRefFor;
  const nameFor = (key: QuestionKey) =>
    refFor(key.threadId, "question", key.requestId, key.questionId, key.attempt).pipe(
      Effect.map(storeName),
    );

  const save: QuestionSecrets["Service"]["save"] = Effect.fn("QuestionSecrets.save")(
    function* (input) {
      const encoded = yield* encodeStored({
        projectId: input.projectId,
        value: input.value,
        savedAt: yield* Clock.currentTimeMillis,
      }).pipe(Effect.orDie);
      yield* store
        .set(yield* nameFor(input), new TextEncoder().encode(encoded))
        .pipe(
          Effect.mapError((cause) => new SecretRequestError({ reason: "store_failed", cause })),
        );
    },
  );

  const discard: QuestionSecrets["Service"]["discard"] = Effect.fn("QuestionSecrets.discard")(
    function* (input) {
      yield* store.remove(yield* nameFor(input)).pipe(
        Effect.catch((error) =>
          // The hourly sweep removes what stays behind.
          Effect.logWarning("Could not delete a secret answer", { errorTag: error._tag }),
        ),
      );
    },
  );

  const take = Effect.fn("QuestionSecrets.take")(function* (
    input: QuestionKey & { readonly projectId: ProjectId },
  ) {
    const name = yield* nameFor(input);
    const stored = yield* store
      .get(name)
      .pipe(Effect.mapError((cause) => new SecretRequestError({ reason: "read_failed", cause })));
    const decoded = Option.flatMap(stored, (bytes) =>
      decodeStored(new TextDecoder().decode(bytes)),
    );
    if (Option.isNone(decoded) || decoded.value.projectId !== input.projectId) {
      return yield* new SecretRequestError({ reason: "ref_unavailable" });
    }
    // One use: a value that cannot be deleted is not handed out.
    yield* store
      .remove(name)
      .pipe(
        Effect.mapError((cause) => new SecretRequestError({ reason: "consume_failed", cause })),
      );
    if ((yield* Clock.currentTimeMillis) - decoded.value.savedAt > SECRET_REF_TTL_MS) {
      return yield* new SecretRequestError({ reason: "ref_expired" });
    }
    return decoded.value.value;
  });

  const deliver: QuestionSecrets["Service"]["deliver"] = Effect.fn("QuestionSecrets.deliver")(
    function* ({ answers, ...request }) {
      const entries = yield* Effect.forEach(Object.entries(answers), ([questionId, answer]) =>
        isStoredSecretAnswer(answer)
          ? take({ ...request, questionId, attempt: answer.attempt }).pipe(
              Effect.map((value) => [questionId, value] as const),
            )
          : Effect.succeed([questionId, answer] as const),
      );
      // Entries, so a question id such as `__proto__` stays an own key.
      return Object.fromEntries(entries);
    },
  );

  return QuestionSecrets.of({ save, discard, deliver });
});

export const layer = Layer.effect(QuestionSecrets, make);
