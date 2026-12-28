// Answers stay in the secret store behind one-use refs; orchestration records only request status.
// Consuming tools keep values out of transcripts, projections, clients and model context.
// A `file` request instead moves its value to an owner-only file for the agent's own shell.
// A secret the user pasted in chat goes straight to such a file, with no card.
import {
  CommandId,
  type ProjectId,
  type RuntimeRequestId,
  type SecretRef,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Command,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { SecretReference } from "@t3tools/contracts/secretReference";
import {
  isStoredSecretAnswer,
  SecretRequestError,
  type SecretRequestAnswerInput,
  type SecretRequestExtendInput,
  type SecretRequestExtendResult,
} from "@t3tools/contracts/secretRequest";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { formValueProblem } from "@t3tools/shared/questionAnswers";

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as Metrics from "../observability/Metrics.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as QuestionSecrets from "./QuestionSecrets.ts";
import {
  decodeStored,
  encodeStored,
  makeRefFor,
  SECRET_REF_PREFIX,
  SECRET_REF_TTL_MS,
  storeName,
} from "./secretRefs.ts";

const REF_PATTERN = /^secret-ref:[0-9a-f]{32}$/;
/** How much longer one "Give me longer" keeps a form open. */
const EXTENSION_MS = 10 * 60 * 1000;
const STORE_NAME_PATTERN = /^(secret-request-[0-9a-f]{32})\.bin$/;
const FILE_NAME_PATTERN = /^[0-9a-f]{32}(\.partial)?$/;

type SecretRequestItem = Extract<OrchestrationV2TurnItem, { readonly type: "secret_request" }>;
type QuestionItem = Extract<OrchestrationV2TurnItem, { readonly type: "user_input_request" }>;
type RespondCommand = Extract<OrchestrationV2Command, { readonly type: "runtime-request.respond" }>;
/** `undefined` names the value of a request without fields. */
type FieldName = string | undefined;
const fieldNames = (item: SecretRequestItem): ReadonlyArray<FieldName> =>
  item.fields?.map((field) => field.name) ?? [undefined];

/**
 * The answer's value per answered field, or undefined unless it answers every required field,
 * no unknown ones, and at least one.
 */
function answerValues(
  item: SecretRequestItem,
  answer: Exclude<
    SecretRequestAnswerInput["answer"],
    { readonly type: "decline" } | { readonly type: "question" }
  >,
): ReadonlyArray<readonly [FieldName, string]> | undefined {
  if (item.fields === undefined)
    return "secret" in answer ? [[undefined, answer.secret]] : undefined;
  if (!("values" in answer)) return undefined;
  const { values } = answer;
  const entries: Array<readonly [string, string]> = [];
  for (const field of item.fields) {
    const value = Object.hasOwn(values, field.name) ? values[field.name] : undefined;
    if (value !== undefined) entries.push([field.name, value]);
    else if (field.optional !== true) return undefined;
  }
  return entries.length > 0 && entries.length === Object.keys(values).length ? entries : undefined;
}

export class SecretRequests extends Context.Service<
  SecretRequests,
  {
    readonly answer: (input: SecretRequestAnswerInput) => Effect.Effect<void, SecretRequestError>;
    /** Moves a pending request's deadline later and returns it. */
    readonly extend: (
      input: SecretRequestExtendInput,
    ) => Effect.Effect<SecretRequestExtendResult, SecretRequestError>;
    /**
     * Stores the answers to questions marked as secret and hands `dispatch` a command with markers
     * in their place, so it can be recorded and logged. An answer that is not taken is deleted.
     */
    readonly respond: <A, E, R>(
      command: RespondCommand,
      dispatch: (command: RespondCommand) => Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | SecretRequestError, R>;
    readonly savedRef: (input: {
      readonly threadId: ThreadId;
      readonly turnItemId: string;
    }) => Effect.Effect<Option.Option<SecretRef>>;
    readonly consume: (input: {
      readonly ref: SecretRef;
      readonly projectId: ProjectId;
    }) => Effect.Effect<string, SecretRequestError>;
    /** Moves a saved `file` request's values to owner-only files, one per field. */
    readonly saveToFile: (input: {
      readonly threadId: ThreadId;
      readonly turnItemId: string;
    }) => Effect.Effect<
      { readonly file: string } | { readonly files: { readonly [name: string]: string } },
      SecretRequestError
    >;
    /** Writes a secret the user pasted in chat, or one read through `reference`, to an owner-only file and returns its path. */
    readonly savePasted: (
      input: {
        readonly threadId: ThreadId;
        /** The provider session's namespace, so two sessions' keys never share a file. */
        readonly requestNamespace: string;
        readonly requestKey: string;
      } & ({ readonly value: string } | { readonly reference: SecretReference }),
    ) => Effect.Effect<string, SecretRequestError>;
  }
>()("t3/secrets/SecretRequests") {}

const make = Effect.gen(function* () {
  const store = yield* ServerSecretStore.ServerSecretStore;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const resolver = yield* SecretResolver.SecretResolver;
  const random = yield* SecureRandom.SecureRandom;
  // Beside the store's own files so the same owner-only directory and cleanup rules apply.
  const filesDir = store.directory === undefined ? undefined : path.join(store.directory, "files");

  const questionSecrets = yield* QuestionSecrets.make;
  const deriveRef = yield* makeRefFor;
  const refFor = (threadId: ThreadId, turnItemId: string, field?: string) =>
    field === undefined ? deriveRef(threadId, turnItemId) : deriveRef(threadId, turnItemId, field);
  const removeAnswered = (threadId: ThreadId, item: SecretRequestItem) =>
    Effect.forEach(fieldNames(item), (field) =>
      refFor(threadId, item.id, field).pipe(Effect.flatMap((ref) => removeLogged(storeName(ref)))),
    );

  const readReference = Effect.fn("SecretRequests.readReference")(function* (
    reference: SecretReference,
  ) {
    // The resolver keeps failed reads for the server's life; a retry after unlocking must re-read.
    yield* resolver.invalidate([reference]);
    const [value] = yield* resolver.read([reference]);
    if (value === undefined || value.trim() === "") {
      return yield* new SecretRequestError({
        reason: "reference_unreadable",
        provider: yield* resolver.label(reference.provider),
      });
    }
    return value;
  });

  const loadQuestion = Effect.fn("SecretRequests.loadQuestion")(function* (
    threadId: ThreadId,
    question: { readonly requestId: RuntimeRequestId } | { readonly turnItemId: string },
  ) {
    const records = yield* threadManagement
      .getThreadRecords(threadId, ["turnItems", "runtimeRequests"], {
        turnItemTypes: ["user_input_request"],
        ...("requestId" in question
          ? { turnItemRequestIds: [question.requestId] }
          : { turnItemStatuses: ["waiting" as const] }),
        runtimeRequestStatuses: ["pending"],
        messageRoles: [],
      })
      .pipe(Effect.mapError((cause) => new SecretRequestError({ reason: "load_failed", cause })));
    const item = records.turnItems.find(
      (candidate): candidate is QuestionItem =>
        candidate.type === "user_input_request" &&
        ("requestId" in question
          ? candidate.requestId === question.requestId
          : candidate.id === question.turnItemId),
    );
    const request = records.runtimeRequests.find((candidate) => candidate.id === item?.requestId);
    return { projectId: records.thread.projectId, item, request };
  });

  // A resend of one command shares its stored value, so it waits for the first to be done.
  const responding = yield* KeyedLock.make<CommandId>();
  const respondOnce = Effect.fn("SecretRequests.respond")(function* <A, E, R>(
    command: RespondCommand,
    dispatch: (command: RespondCommand) => Effect.Effect<A, E, R>,
  ) {
    const { answers, commandId, requestId, threadId } = command;
    if (answers === undefined) return yield* dispatch(command);
    const { projectId, item, request } = yield* loadQuestion(threadId, { requestId });
    const secrets = new Map(
      item?.questions.flatMap((question) =>
        question.secret === true ? [[question.id, question] as const] : [],
      ),
    );
    if (secrets.size === 0) return yield* dispatch(command);

    const toStore: Array<readonly [string, string]> = [];
    const entries: Array<readonly [string, unknown]> = [];
    for (const [questionId, answer] of Object.entries(answers)) {
      const question = secrets.get(questionId);
      // Only this method may say a value was stored.
      if (isStoredSecretAnswer(answer) || (question !== undefined && typeof answer !== "string")) {
        return yield* new SecretRequestError({ reason: "fields_mismatch" });
      }
      if (question === undefined) {
        entries.push([questionId, answer]);
        continue;
      }
      // A skipped optional question has nothing to store.
      if (typeof answer !== "string" || answer === "") continue;
      // Checked here because nothing past this point sees the value.
      if (formValueProblem(answer.trim(), question.valueType) !== null) {
        return yield* new SecretRequestError({ reason: "answer_refused" });
      }
      toStore.push([questionId, answer]);
      entries.push([questionId, { storedSecret: true, attempt: commandId }]);
    }
    const marked = { ...command, answers: Object.fromEntries(entries) };
    // A resend gets the first try's outcome, and must not store a value nobody will read.
    if (yield* threadManagement.hasReceipt(commandId)) return yield* dispatch(marked);
    if (request === undefined) return yield* new SecretRequestError({ reason: "already_answered" });
    // An agent that stopped waiting would get the answer as a message, in plain sight.
    if (request.responseCapability.type !== "live") {
      return yield* new SecretRequestError({ reason: "agent_stopped" });
    }
    return yield* Effect.forEach(
      toStore,
      ([questionId, value]) =>
        questionSecrets.save({
          threadId,
          projectId,
          requestId,
          questionId,
          attempt: commandId,
          value,
        }),
      { discard: true },
    ).pipe(
      Effect.andThen(dispatch(marked)),
      // Interrupted or failed. Dispatch can still have been taken, and then the agent reads it.
      Effect.onError(() =>
        Effect.gen(function* () {
          if (yield* threadManagement.hasAcceptedReceipt(commandId)) return;
          yield* Effect.forEach(
            toStore,
            ([questionId]) =>
              questionSecrets.discard({ threadId, requestId, questionId, attempt: commandId }),
            { discard: true },
          );
        }),
      ),
    );
  });
  const respond: SecretRequests["Service"]["respond"] = (command, dispatch) =>
    responding.withLock(command.commandId, respondOnce(command, dispatch));

  const answerQuestion = Effect.fn("SecretRequests.answerQuestion")(function* (
    input: Pick<SecretRequestAnswerInput, "threadId" | "turnItemId">,
    answers: Readonly<Record<string, string | ReadonlyArray<string>>>,
  ) {
    const { item, request } = yield* loadQuestion(input.threadId, { turnItemId: input.turnItemId });
    if (item === undefined || request === undefined) {
      return yield* new SecretRequestError({ reason: "already_answered" });
    }
    // Two tries, from one app or two, never share a command: each keeps its own stored value.
    const commandId = CommandId.make(`secret-question:${item.requestId}:${yield* random.uuidV4()}`);
    yield* respond(
      {
        type: "runtime-request.respond",
        commandId,
        threadId: input.threadId,
        requestId: item.requestId,
        answers,
        createdBy: "user",
      },
      (command) =>
        threadManagement.dispatch(command).pipe(
          Effect.catch((cause) =>
            Effect.gen(function* () {
              const accepted = yield* threadManagement.hasAcceptedReceipt(commandId);
              return yield* new SecretRequestError({
                reason: accepted ? "record_failed" : "answer_refused",
                cause,
              });
            }),
          ),
        ),
    );
  });

  const loadSecretRequest = Effect.fn("SecretRequests.loadSecretRequest")(function* (
    input: Pick<SecretRequestAnswerInput, "threadId" | "turnItemId">,
  ) {
    const records = yield* threadManagement
      .getThreadRecords(input.threadId, ["runs", "turnItems"], {
        turnItemTypes: ["secret_request"],
        messageRoles: [],
      })
      .pipe(Effect.mapError((cause) => new SecretRequestError({ reason: "load_failed", cause })));
    const item = records.turnItems.find((candidate) => candidate.id === input.turnItemId);
    if (item?.type !== "secret_request" || item.runId === null || item.nodeId === null) {
      return yield* new SecretRequestError({ reason: "not_found" });
    }
    if (item.secretStatus !== "pending") {
      return yield* new SecretRequestError({ reason: "already_answered" });
    }
    const run = records.runs.find((candidate) => candidate.id === item.runId);
    if (run === undefined || ThreadManagementService.isTerminalRunStatus(run.status)) {
      return yield* new SecretRequestError({ reason: "agent_stopped" });
    }
    const { runId, nodeId } = item;
    return {
      projectId: records.thread.projectId,
      item,
      /** The command that records this request again with only what changed. */
      record: {
        type: "secret_request.record" as const,
        threadId: input.threadId,
        runId,
        nodeId,
        turnItemId: item.id,
        label: item.label,
        reason: item.reason,
        ...(item.url === undefined ? {} : { url: item.url }),
        ...(item.placeholder === undefined ? {} : { placeholder: item.placeholder }),
        ...(item.delivery === undefined ? {} : { delivery: item.delivery }),
        ...(item.fields === undefined ? {} : { fields: item.fields }),
      },
    };
  });

  const extend: SecretRequests["Service"]["extend"] = Effect.fn("SecretRequests.extend")(
    function* (input) {
      const { item, record } = yield* loadSecretRequest(input);
      if (item.expiresAt === undefined || item.extendableUntil === undefined) {
        return yield* new SecretRequestError({ reason: "extend_limit" });
      }
      const closesAt = Date.parse(item.expiresAt);
      const latest = Date.parse(item.extendableUntil);
      const next = Math.min(closesAt + EXTENSION_MS, latest);
      if (!(next > closesAt)) return yield* new SecretRequestError({ reason: "extend_limit" });
      const expiresAt = DateTime.formatIso(DateTime.makeUnsafe(next));
      yield* threadManagement
        .dispatch({
          ...record,
          // Two clicks on one deadline name the same command, so they add time once.
          commandId: CommandId.make(`secret-request:${item.id}:extend:${next}`),
          expiresAt,
          secretStatus: "pending",
        })
        .pipe(Effect.mapError((cause) => new SecretRequestError({ reason: "load_failed", cause })));
      // The form may have closed while this was on its way.
      const extended = yield* loadSecretRequest(input);
      return { expiresAt: extended.item.expiresAt ?? expiresAt };
    },
  );

  // One answer at a time: fields are stored one by one, so two racing answers could otherwise
  // each keep some of their values on one card.
  const answerLock = yield* Semaphore.make(1);
  const answer: SecretRequests["Service"]["answer"] = Effect.fn("SecretRequests.answer")(function* (
    input,
  ) {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.thread_id": input.threadId,
      "secret_request.answer": input.answer.type,
    });
    if (input.answer.type === "question") return yield* answerQuestion(input, input.answer.answers);
    const { projectId, item, record } = yield* loadSecretRequest(input);
    // Past its time the form is closed, though the wait that says so may not have ended yet.
    if (
      input.answer.type !== "decline" &&
      item.expiresAt !== undefined &&
      Date.parse(item.expiresAt) <= (yield* Clock.currentTimeMillis)
    ) {
      return yield* new SecretRequestError({ reason: "extend_limit" });
    }
    // Overwrite before recording under answerLock so retries replace stale values from failed attempts.
    const values =
      input.answer.type === "decline"
        ? undefined
        : input.answer.type === "reference" && item.fields === undefined
          ? [[undefined, yield* readReference(input.answer.reference)] as const]
          : (answerValues(item, input.answer) ??
            (yield* new SecretRequestError({ reason: "fields_mismatch" })));
    const removeField = (field: FieldName) =>
      refFor(input.threadId, item.id, field).pipe(
        Effect.flatMap((ref) => store.remove(storeName(ref))),
        Effect.mapError(
          (error) => new SecretRequestError({ reason: "store_failed", cause: error }),
        ),
      );
    if (values === undefined) {
      yield* Effect.forEach(fieldNames(item), removeField);
    } else {
      const savedAt = yield* Clock.currentTimeMillis;
      const answeredFields = new Set(values.map(([field]) => field));
      const omittedFields = fieldNames(item).filter((field) => !answeredFields.has(field));
      // Cleared when interrupted too, or a retry would keep these values beside its own.
      yield* Effect.gen(function* () {
        yield* Effect.forEach(values, ([field, value]) =>
          Effect.gen(function* () {
            const encoded = yield* encodeStored({
              projectId,
              value,
              savedAt,
            }).pipe(Effect.orDie);
            yield* store
              .set(
                storeName(yield* refFor(input.threadId, item.id, field)),
                new TextEncoder().encode(encoded),
              )
              .pipe(
                Effect.mapError(
                  (error) => new SecretRequestError({ reason: "store_failed", cause: error }),
                ),
              );
          }),
        );
        yield* Effect.forEach(omittedFields, removeField);
      }).pipe(Effect.onError(() => removeAnswered(input.threadId, item)));
    }
    const secretStatus = values === undefined ? "declined" : "saved";
    yield* threadManagement
      .dispatch({
        ...record,
        commandId: CommandId.make(`secret-request:${item.id}:${secretStatus}`),
        secretStatus,
      })
      .pipe(
        Effect.mapError((cause) => new SecretRequestError({ reason: "record_failed", cause })),
        // Clear failed saves so the pending card can be answered again.
        Effect.tapError(() =>
          values !== undefined ? removeAnswered(input.threadId, item) : Effect.void,
        ),
      );
    if (values === undefined) return;
    // The wait may have closed the card; delete unrecorded answers because no one receives their refs.
    const recorded = yield* threadManagement
      .getThreadRecords(input.threadId, ["turnItems"], {
        turnItemTypes: ["secret_request"],
        messageRoles: [],
      })
      .pipe(Effect.mapError((cause) => new SecretRequestError({ reason: "record_failed", cause })));
    const card = recorded.turnItems.find((candidate) => candidate.id === item.id);
    if (card?.type === "secret_request" && card.secretStatus !== "saved") {
      yield* removeAnswered(input.threadId, item);
      return yield* new SecretRequestError({ reason: "agent_stopped" });
    }
  }, answerLock.withPermits(1));

  const savedRef: SecretRequests["Service"]["savedRef"] = Effect.fn("SecretRequests.savedRef")(
    function* (input) {
      const ref = yield* refFor(input.threadId, input.turnItemId);
      const stored = yield* store.get(storeName(ref)).pipe(Effect.orElseSucceed(Option.none));
      return Option.map(stored, () => ref);
    },
  );

  const removeLogged = (name: string) =>
    store.remove(name).pipe(
      Effect.as(true),
      Effect.catch((error) =>
        Effect.logWarning("Could not delete a secret request value", {
          errorTag: error._tag,
        }).pipe(Effect.as(false)),
      ),
    );

  // Serialize get/remove so concurrent consumers cannot read the same one-use ref.
  const consumeLock = yield* Semaphore.make(1);
  const consume: SecretRequests["Service"]["consume"] = (input) =>
    consumeRef(input).pipe(
      consumeLock.withPermits(1),
      Effect.tap(() => Metrics.increment(Metrics.secretRefsConsumedTotal, { result: "used" })),
      Effect.tapError(() =>
        Metrics.increment(Metrics.secretRefsConsumedTotal, { result: "rejected" }),
      ),
      Effect.withSpan("SecretRequests.consume"),
    );

  /** A live ref's value, left in the store. */
  const readRef = Effect.fn("SecretRequests.readRef")(function* (input: {
    readonly ref: SecretRef;
    readonly projectId: ProjectId;
  }) {
    if (!REF_PATTERN.test(input.ref))
      return yield* new SecretRequestError({ reason: "invalid_ref" });
    const stored = yield* store
      .get(storeName(input.ref))
      .pipe(Effect.mapError((cause) => new SecretRequestError({ reason: "read_failed", cause })));
    const decoded = Option.flatMap(stored, (bytes) =>
      decodeStored(new TextDecoder().decode(bytes)),
    );
    if (Option.isNone(decoded) || decoded.value.projectId !== input.projectId) {
      return yield* new SecretRequestError({ reason: "ref_unavailable" });
    }
    if ((yield* Clock.currentTimeMillis) - decoded.value.savedAt > SECRET_REF_TTL_MS) {
      yield* removeLogged(storeName(input.ref));
      return yield* new SecretRequestError({ reason: "ref_expired" });
    }
    return decoded.value.value;
  });

  const consumeRef = Effect.fn("SecretRequests.consumeRef")(function* (input: {
    readonly ref: SecretRef;
    readonly projectId: ProjectId;
  }) {
    const value = yield* readRef(input);
    // One use: the value moves into whatever consumed it. If it cannot be
    // deleted, it is not handed out, so a ref is never used twice.
    if (!(yield* removeLogged(storeName(input.ref)))) {
      return yield* new SecretRequestError({ reason: "consume_failed" });
    }
    return value;
  });

  const writeSecretFile = (dir: string, file: string, value: string) => {
    const partial = `${file}.partial`;
    return fileSystem.makeDirectory(dir, { recursive: true, mode: 0o700 }).pipe(
      Effect.andThen(fileSystem.chmod(dir, 0o700)),
      Effect.andThen(fileSystem.remove(partial, { force: true })),
      // `wx` never follows or replaces an existing path.
      Effect.andThen(
        fileSystem.writeFile(partial, new TextEncoder().encode(value), {
          flag: "wx",
          mode: 0o600,
        }),
      ),
      Effect.andThen(fileSystem.rename(partial, file)),
      Effect.mapError((cause) => new SecretRequestError({ reason: "store_failed", cause })),
    );
  };

  const saveToFile: SecretRequests["Service"]["saveToFile"] = Effect.fn(
    "SecretRequests.saveToFile",
  )(function* (input) {
    const records = yield* threadManagement
      .getThreadRecords(input.threadId, ["turnItems"], {
        turnItemTypes: ["secret_request"],
        messageRoles: [],
      })
      .pipe(Effect.mapError((cause) => new SecretRequestError({ reason: "load_failed", cause })));
    const item = records.turnItems.find((candidate) => candidate.id === input.turnItemId);
    // Only a card that told the user the agent's commands can read the value may write it out.
    if (
      item?.type !== "secret_request" ||
      item.secretStatus !== "saved" ||
      item.delivery !== "file"
    ) {
      return yield* new SecretRequestError({ reason: "not_a_file_request" });
    }
    if (filesDir === undefined) return yield* new SecretRequestError({ reason: "store_failed" });
    const projectId = records.thread.projectId;
    const deliver = Effect.fn("SecretRequests.deliverFile")(function* (field: FieldName) {
      const ref = yield* refFor(input.threadId, item.id, field);
      const file = path.join(filesDir, ref.slice(SECRET_REF_PREFIX.length));
      // One use: the file counts as delivered only once the stored copy is gone. A retry with the
      // same clientRequestId gets the file the first call wrote and finishes that removal.
      const removeStored = removeLogged(storeName(ref)).pipe(
        Effect.flatMap((removed) =>
          removed ? Effect.succeed(file) : new SecretRequestError({ reason: "consume_failed" }),
        ),
      );
      if (yield* fileSystem.exists(file).pipe(Effect.orElseSucceed(() => false))) {
        return yield* removeStored;
      }
      // The stored value goes only after the file is complete, so a failed write can retry.
      const value = yield* readRef({ ref, projectId });
      yield* writeSecretFile(filesDir, file, value);
      return yield* removeStored;
    });
    const { fields } = item;
    return yield* Effect.gen(function* () {
      if (fields === undefined) return { file: yield* deliver(undefined) };
      const files: Record<string, string> = {};
      for (const field of fields) {
        const file = yield* deliver(field.name).pipe(
          // An optional field the user left empty was never stored.
          Effect.catchIf(
            (error) => field.optional === true && error.reason === "ref_unavailable",
            () => Effect.undefined,
          ),
        );
        if (file !== undefined) files[field.name] = file;
      }
      return { files };
    }).pipe(consumeLock.withPermits(1));
  });

  const savePasted: SecretRequests["Service"]["savePasted"] = Effect.fn(
    "SecretRequests.savePasted",
  )(function* (input) {
    if (filesDir === undefined) return yield* new SecretRequestError({ reason: "store_failed" });
    const ref = yield* refFor(
      input.threadId,
      `pasted\u0000${input.requestNamespace}\u0000${input.requestKey}`,
    );
    const file = path.join(filesDir, ref.slice(SECRET_REF_PREFIX.length));
    // Read outside the lock: a locked provider can wait on an unlock prompt.
    const value = "reference" in input ? yield* readReference(input.reference) : input.value;
    // A retry with the same clientRequestId gets the file the first call wrote, unchanged, so a
    // command already holding that path never reads another value.
    return yield* Effect.gen(function* () {
      if (yield* fileSystem.exists(file).pipe(Effect.orElseSucceed(() => false))) return file;
      yield* writeSecretFile(filesDir, file, value);
      return file;
    }).pipe(consumeLock.withPermits(1));
  });

  const sweepExpired = Effect.gen(function* () {
    if (store.directory === undefined) return;
    const now = yield* Clock.currentTimeMillis;
    const names = (yield* fileSystem.readDirectory(store.directory)).flatMap((file) => {
      const match = STORE_NAME_PATTERN.exec(file);
      return match?.[1] === undefined ? [] : [match[1]];
    });
    let removed = 0;
    for (const name of names) {
      const stored = yield* store.get(name).pipe(Effect.orElseSucceed(Option.none));
      const decoded = Option.flatMap(stored, (bytes) =>
        decodeStored(new TextDecoder().decode(bytes)),
      );
      if (Option.isSome(decoded) && now - decoded.value.savedAt <= SECRET_REF_TTL_MS) continue;
      if (yield* removeLogged(name)) removed += 1;
    }
    yield* Effect.annotateCurrentSpan({ "secret_request.expired_removed": removed });
  }).pipe(
    Effect.catchCause((cause) => Effect.logWarning("Could not sweep expired secret refs", cause)),
    Effect.withSpan("SecretRequests.sweepExpired"),
  );
  const sweepExpiredFiles = Effect.gen(function* () {
    if (filesDir === undefined || !(yield* fileSystem.exists(filesDir))) return;
    const now = yield* Clock.currentTimeMillis;
    let removed = 0;
    for (const name of yield* fileSystem.readDirectory(filesDir)) {
      if (!FILE_NAME_PATTERN.test(name)) continue;
      const file = path.join(filesDir, name);
      const { mtime } = yield* fileSystem.stat(file);
      if (Option.exists(mtime, (time) => now - time.getTime() <= SECRET_REF_TTL_MS)) continue;
      yield* fileSystem.remove(file);
      removed += 1;
    }
    yield* Effect.annotateCurrentSpan({ "secret_request.expired_files_removed": removed });
  }).pipe(
    Effect.catchCause((cause) => Effect.logWarning("Could not sweep expired secret files", cause)),
    Effect.withSpan("SecretRequests.sweepExpiredFiles"),
  );
  const sweep = Effect.andThen(sweepExpired, sweepExpiredFiles);
  yield* sweep;
  yield* sweep.pipe(
    Effect.delay("1 hour"),
    Effect.repeat(Schedule.spaced("1 hour")),
    Effect.forkScoped,
  );

  return SecretRequests.of({
    answer,
    extend,
    respond,
    savedRef,
    consume,
    saveToFile,
    savePasted,
  });
});

export const layer = Layer.effect(SecretRequests, make);
