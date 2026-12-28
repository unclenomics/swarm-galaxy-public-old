import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Command,
  OrchestrationV2UserInputQuestion,
} from "@t3tools/contracts/orchestrationV2";
import { SECRET_ANSWER_MASK } from "@t3tools/contracts/secretRequest";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as AskingAgent from "../../testkit/AskingAgent.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { makeRecorder } from "../../testkit/recordedText.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as LegacyV1ThreadImporter from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { USER_ONLY_QUESTION_NOTE } from "../orchestration-v2/userOnlyQuestion.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as QuestionSecrets from "./QuestionSecrets.ts";
import * as SecretRequests from "./SecretRequests.ts";

const {
  askedItemId: turnItemId,
  askedRequestId: requestId,
  askingThreadId: threadId,
  PRACTICE_KEY,
} = AskingAgent;
const OTHER_KEY = "practice-key-for-tests-only-5521";

const isStoredAnswer = (name: string) =>
  name.startsWith("secret-request-") && !name.includes("salt");

/** What a test does to the secret store while an answer is on its way. */
interface StoreControl {
  /** Set to make saving an answer fail. */
  failSaves: boolean;
  /** How many reads of a stored answer fail from now on. */
  failReads: number;
  /** Runs once an answer holding this text is saved. */
  afterSave: { readonly text: string; readonly run: Effect.Effect<void> } | undefined;
  /** Closed to keep the agent from reading an answer yet. */
  readonly reads: Latch.Latch;
}

/** A running agent that asked for a key and a region, on a real database and effect worker. */
const withAskingAgent = <A, E, R>(
  body: (input: {
    readonly delivered: Queue.Dequeue<AskingAgent.DeliveredAnswer>;
    readonly recorder: ReturnType<typeof makeRecorder>;
    readonly control: StoreControl;
  }) => Effect.Effect<A, E, R>,
  asks: Pick<Parameters<typeof AskingAgent.startAsking>[0], "questions" | "toolForm"> = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const secretsDir = yield* fs.makeTempDirectoryScoped({ prefix: "question-secrets-test-" });
    const { adapter, delivered, started } = yield* AskingAgent.makeAskingAgent;
    const control: StoreControl = {
      failSaves: false,
      failReads: 0,
      afterSave: undefined,
      reads: yield* Latch.make(true),
    };
    const recorder = makeRecorder();

    const layerSecretStore = Layer.effect(
      ServerSecretStore.ServerSecretStore,
      Effect.map(ServerSecretStore.ServerSecretStore, (store) =>
        ServerSecretStore.ServerSecretStore.of({
          ...store,
          get: (name) => {
            if (!isStoredAnswer(name)) return store.get(name);
            if (control.failReads > 0) {
              control.failReads -= 1;
              return Effect.fail(
                new ServerSecretStore.SecretStoreReadError({
                  resource: "a secret",
                  cause: new Error("The disk is busy."),
                }),
              );
            }
            return control.reads.await.pipe(Effect.andThen(store.get(name)));
          },
          set: (name, value) => {
            if (!isStoredAnswer(name)) return store.set(name, value);
            if (control.failSaves) {
              return Effect.fail(
                new ServerSecretStore.SecretStorePersistError({
                  resource: "a secret",
                  cause: new Error("The disk is full."),
                }),
              );
            }
            const { afterSave } = control;
            return store
              .set(name, value)
              .pipe(
                Effect.andThen(
                  afterSave !== undefined &&
                    new TextDecoder().decode(value).includes(afterSave.text)
                    ? afterSave.run
                    : Effect.void,
                ),
              );
          },
        }),
      ),
    ).pipe(
      Layer.provide(ServerSecretStore.layer),
      Layer.provide(
        Layer.effect(
          ServerConfig.ServerConfig,
          Effect.map(ServerConfig.ServerConfig, (config) => ({ ...config, secretsDir })),
        ).pipe(
          Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "question-secrets-" })),
        ),
      ),
      Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
    );
    const layerDb = SqlitePersistence.layerMemory;
    const layerCore = ProviderReplayHarness.layerWithRegistry(
      { name: "question-secrets" },
      ProviderAdapterRegistry.layerFromAdapters([adapter]),
      { databaseLayer: layerDb },
    ).pipe(
      Layer.provide(
        QuestionSecrets.layer.pipe(
          Layer.provide(layerSecretStore),
          Layer.provide(NodeCrypto.layer),
        ),
      ),
    );
    const layerThreads = ThreadManagementService.layer.pipe(
      Layer.provideMerge(layerCore),
      Layer.provide(
        LegacyV1ThreadImporter.layer.pipe(Layer.provide(layerCore), Layer.provide(layerDb)),
      ),
      Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(layerDb))),
      Layer.provideMerge(ServerSettings.layerTest()),
    );
    const layerAll = SecretRequests.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          NodeCrypto.layer,
          NodeServices.layer,
          SecretResolver.layer({ drivers: [], secretProviders: Effect.succeed({}) }).pipe(
            Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
          ),
          layerSecretStore,
          layerThreads,
          layerDb,
        ),
      ),
    );

    return yield* AskingAgent.startAsking({ ...asks, started }).pipe(
      Effect.andThen(body({ delivered, recorder, control })),
      Effect.provide(Layer.provideMerge(layerAll, recorder.layer)),
      recorder.withTracer,
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

/** Every row of every table, as text. */
const storedHistory = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%_fts%'`;
  const rows = yield* Effect.forEach(tables, ({ name }) =>
    sql`SELECT * FROM ${sql(name)}`.pipe(Effect.map((found) => ({ name, found }))),
  );
  return JSON.stringify(rows);
});

const storedAnswers = Effect.gen(function* () {
  const store = yield* ServerSecretStore.ServerSecretStore;
  const fs = yield* FileSystem.FileSystem;
  return (yield* fs.readDirectory(store.directory!)).filter(isStoredAnswer);
});

const answerFromNewApp = (answers: Readonly<Record<string, string | ReadonlyArray<string>>>) =>
  Effect.flatMap(SecretRequests.SecretRequests, (secrets) =>
    secrets.answer({ threadId, turnItemId, answer: { type: "question", answers } }),
  );

type RespondCommand = Extract<OrchestrationV2Command, { readonly type: "runtime-request.respond" }>;

/** What an app from before private questions sends: the key like any other answer. */
const answerFromOlderApp = (commandId: string, answers: RespondCommand["answers"]) =>
  Effect.gen(function* () {
    const secrets = yield* SecretRequests.SecretRequests;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    return yield* secrets.respond(
      {
        type: "runtime-request.respond",
        commandId: CommandId.make(commandId),
        threadId,
        requestId,
        ...(answers === undefined ? {} : { answers }),
      },
      orchestrator.dispatch,
    );
  });

const askedItem = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projection = yield* orchestrator.getThreadProjection(threadId);
  const item = projection.turnItems.find((candidate) => candidate.id === turnItemId);
  assert(item?.type === "user_input_request");
  return item;
});

it.live("delivers a secret answer to the agent and keeps it out of history and logs", () =>
  withAskingAgent(({ delivered, recorder }) =>
    Effect.gen(function* () {
      yield* answerFromNewApp({ key: PRACTICE_KEY, region: "Virginia" });
      const response = yield* Queue.take(delivered);
      assert.isTrue(response.answers?.key === PRACTICE_KEY, "the agent got what was typed");
      assert.equal(response.answers?.region, "Virginia");

      const item = yield* askedItem;
      assert.equal(item.status, "completed");
      assert.deepEqual(item.questionAnswer?.answers, {
        key: SECRET_ANSWER_MASK,
        region: "Virginia",
      });
      const history = yield* storedHistory;
      assert.include(history, "Virginia");
      assert.include(history, "storedSecret");
      assert.isFalse(history.includes(PRACTICE_KEY), "history holds the secret");
      assert.isAbove(recorder.count().spans, 0);
      assert.isFalse(recorder.text().includes(PRACTICE_KEY), "logs or traces hold the secret");

      // One use, and answered once.
      assert.isEmpty(yield* storedAnswers);
      const again = yield* Effect.flip(answerFromNewApp({ key: PRACTICE_KEY, region: "Virginia" }));
      assert.equal(again.reason, "already_answered");
    }),
  ),
);

it.live("keeps a key that could not be saved out of history and logs, and can be tried again", () =>
  withAskingAgent(({ delivered, recorder, control }) =>
    Effect.gen(function* () {
      control.failSaves = true;
      const failed = yield* Effect.flip(
        answerFromNewApp({ key: PRACTICE_KEY, region: "Virginia" }),
      );
      assert.equal(failed.reason, "store_failed");
      // The way an app sees and reports it.
      yield* Effect.logError("Could not answer", failed, Cause.fail(failed)).pipe(
        Effect.annotateLogs({ failed }),
      );
      const older = yield* Effect.flip(
        answerFromOlderApp("older-app", { key: PRACTICE_KEY, region: "Virginia" }),
      );
      assert.deepInclude(older, { _tag: "SecretRequestError", reason: "store_failed" });
      assert.equal((yield* askedItem).status, "waiting");
      assert.isFalse((yield* storedHistory).includes(PRACTICE_KEY), "history holds the secret");
      const recorded = recorder.text();
      assert.include(recorded, "The disk is full.");
      assert.isFalse(recorded.includes(PRACTICE_KEY), "logs or traces hold the secret");

      control.failSaves = false;
      yield* answerFromNewApp({ key: PRACTICE_KEY, region: "Virginia" });
      assert.isTrue((yield* Queue.take(delivered)).answers?.key === PRACTICE_KEY);
    }),
  ),
);

it.effect("the search for leaks finds a key wherever it was left", () =>
  Effect.gen(function* () {
    class HoldsKey {
      readonly inner = { list: [new Map([["entry", PRACTICE_KEY]])] };
    }
    const leaks: Record<string, Effect.Effect<unknown>> = {
      "an object in a message": Effect.logWarning("Saved", new HoldsKey()),
      "an error's cause": Effect.logWarning(
        new Error("Failed", { cause: new Error(`Bad ${PRACTICE_KEY}`) }),
      ),
      "a logged cause": Effect.logError("Failed", Cause.die({ value: PRACTICE_KEY })),
      bytes: Effect.logWarning({ value: new TextEncoder().encode(PRACTICE_KEY) }),
      "a log annotation": Effect.logInfo("Saved").pipe(
        Effect.annotateLogs({ request: { key: PRACTICE_KEY } }),
      ),
      "a log span": Effect.logInfo("Saved").pipe(Effect.withLogSpan(PRACTICE_KEY)),
      "a span's name": Effect.void.pipe(Effect.withSpan(PRACTICE_KEY)),
      "a span attribute": Effect.void.pipe(
        Effect.withSpan("save", { attributes: { answers: { key: PRACTICE_KEY } } }),
      ),
      "a span event": Effect.logInfo("Saved").pipe(
        Effect.andThen(
          Effect.currentSpan.pipe(
            Effect.map((span) => span.event("saved", 0n, { answers: [PRACTICE_KEY] })),
          ),
        ),
        Effect.withSpan("save"),
        Effect.ignore,
      ),
      "a span's failure": Effect.fail({ refused: PRACTICE_KEY }).pipe(
        Effect.withSpan("save"),
        Effect.ignore,
      ),
    };
    for (const [where, leak] of Object.entries(leaks)) {
      const recorder = makeRecorder();
      yield* leak.pipe(Effect.provide(recorder.layer), recorder.withTracer);
      assert.isTrue(recorder.text().includes(PRACTICE_KEY), `missed ${where}`);
    }
  }),
);

it.live("refuses a secret answer sent as an ordinary one, and takes it through the store", () =>
  withAskingAgent(({ delivered, recorder }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* Effect.flip(
        orchestrator.dispatch({
          type: "runtime-request.respond",
          commandId: CommandId.make("plain-answer"),
          threadId,
          requestId,
          answers: { key: PRACTICE_KEY, region: "Virginia" },
        }),
      );
      assert.isFalse((yield* storedHistory).includes(PRACTICE_KEY));

      // Nobody but the server may say a value was stored.
      const forged = yield* Effect.flip(
        answerFromOlderApp("forged", { key: { storedSecret: true, attempt: "older-app" } }),
      );
      assert.deepInclude(forged, { reason: "fields_mismatch" });

      // What an app that doesn't know about secret questions sends is converted on arrival.
      yield* answerFromOlderApp("older-app", { key: PRACTICE_KEY, region: "Virginia" });
      assert.isTrue((yield* Queue.take(delivered)).answers?.key === PRACTICE_KEY);
      assert.isFalse((yield* storedHistory).includes(PRACTICE_KEY));
      assert.isFalse(recorder.text().includes(PRACTICE_KEY), "logs or traces hold the secret");
      assert.isEmpty(yield* storedAnswers);
    }),
  ),
);

it.live.each(["new", "older"] as const)(
  "keeps the %s app's key when two apps answer at once",
  (winner) =>
    withAskingAgent(({ delivered, recorder, control }) =>
      Effect.gen(function* () {
        const send = (app: "new" | "older", key: string) =>
          app === "new"
            ? answerFromNewApp({ key, region: "Virginia" })
            : answerFromOlderApp("older-app", { key, region: "Virginia" }).pipe(Effect.asVoid);
        // The slower app has saved its key when the faster one is taken. The agent has read
        // neither yet, so the slower one's cleanup gets its chance to delete the wrong key.
        yield* control.reads.close;
        const saved = yield* Deferred.make<void>();
        const taken = yield* Latch.make(false);
        control.afterSave = {
          text: OTHER_KEY,
          run: Deferred.succeed(saved, undefined).pipe(Effect.andThen(taken.await)),
        };
        const slower = yield* send(winner === "new" ? "older" : "new", OTHER_KEY).pipe(
          Effect.result,
          Effect.forkChild,
        );
        yield* Deferred.await(saved);
        yield* send(winner, PRACTICE_KEY);
        yield* taken.open;
        assert.isTrue(Result.isFailure(yield* Fiber.join(slower)), "the slower app is told no");
        assert.lengthOf(yield* storedAnswers, 1);

        yield* control.reads.open;
        assert.isTrue((yield* Queue.take(delivered)).answers?.key === PRACTICE_KEY);
        assert.isEmpty(yield* storedAnswers);
        for (const text of [yield* storedHistory, recorder.text()]) {
          assert.isFalse(text.includes(PRACTICE_KEY) || text.includes(OTHER_KEY));
        }
      }),
    ),
);

it.live("answers a resend like the first try, and leaves nothing behind", () =>
  withAskingAgent(({ delivered }) =>
    Effect.gen(function* () {
      const send = answerFromOlderApp("older-app", { key: PRACTICE_KEY, region: "Virginia" });
      const [first, resent] = yield* Effect.all([send, send], { concurrency: 2 });
      assert.equal(resent.sequence, first.sequence);
      assert.isTrue((yield* Queue.take(delivered)).answers?.key === PRACTICE_KEY);
      yield* send;
      assert.isEmpty(yield* storedAnswers);
    }),
  ),
);

it.live("keeps a key whose answer was taken although the sender heard of a failure", () =>
  withAskingAgent(({ delivered, control }) =>
    Effect.gen(function* () {
      const secrets = yield* SecretRequests.SecretRequests;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* control.reads.close;
      const error = yield* Effect.flip(
        secrets.respond(
          {
            type: "runtime-request.respond",
            commandId: CommandId.make("lost-reply"),
            threadId,
            requestId,
            answers: { key: PRACTICE_KEY, region: "Virginia" },
          },
          (command) =>
            orchestrator.dispatch(command).pipe(Effect.andThen(Effect.fail("lost" as const))),
        ),
      );
      assert.equal(error, "lost");
      yield* control.reads.open;
      assert.isTrue((yield* Queue.take(delivered)).answers?.key === PRACTICE_KEY);
    }),
  ),
);

it.live("deletes a key the agent could never be given, and says so in the chat", () =>
  withAskingAgent(({ delivered, recorder, control }) =>
    Effect.gen(function* () {
      control.failReads = Number.POSITIVE_INFINITY;
      yield* answerFromNewApp({ key: PRACTICE_KEY, region: "Virginia" });
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const failure = yield* orchestrator
        .streamStoredEventsFrom({ threadId, eventType: "turn-item.updated" })
        .pipe(
          Stream.filterMap(({ event }) =>
            event.type === "turn-item.updated" && event.payload.type === "error"
              ? Result.succeed(event.payload)
              : Result.failVoid,
          ),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        );
      assert.equal(failure.title, "Answer delivery not confirmed");
      assert.equal(failure.status, "failed");
      assert.isEmpty(yield* storedAnswers);
      // The card is closed, not left waiting for an answer nobody reads.
      assert.equal((yield* askedItem).status, "completed");
      assert.equal(yield* Queue.size(delivered), 0);
      assert.isFalse((yield* storedHistory).includes(PRACTICE_KEY), "history holds the secret");
      assert.isFalse(recorder.text().includes(PRACTICE_KEY), "logs or traces hold the secret");
    }),
  ),
);

it.live("keeps a key for the next try when the agent could not be given it yet", () =>
  withAskingAgent(({ delivered, control }) =>
    Effect.gen(function* () {
      control.failReads = 1;
      yield* answerFromNewApp({ key: PRACTICE_KEY, region: "Virginia" });
      assert.isTrue((yield* Queue.take(delivered)).answers?.key === PRACTICE_KEY);
      assert.isEmpty(yield* storedAnswers);
    }),
  ),
);

const agentAnswers = (commandId: string, answers: RespondCommand["answers"]) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    orchestrator.dispatch({
      type: "runtime-request.respond",
      commandId: CommandId.make(commandId),
      threadId,
      requestId,
      ...(answers === undefined ? {} : { answers }),
      createdBy: "agent",
      creationSource: "mcp",
    }),
  );

it.live("takes no answer from an agent when a question asks for a secret", () =>
  withAskingAgent(() =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(agentAnswers("agent", { region: "Virginia" }));
      assert(refused._tag === "OrchestratorDispatchError");
      assert.equal(refused.cause, USER_ONLY_QUESTION_NOTE);
      assert.equal((yield* askedItem).status, "waiting");
    }),
  ),
);

const TIERS: ReadonlyArray<OrchestrationV2UserInputQuestion> = [
  {
    id: "tiers",
    header: "Tiers",
    question: "Which tiers?",
    options: ["a", "b", "c"].map((value) => ({ label: value, description: value, value })),
    multiSelect: true,
    maxSelections: 2,
    allowCustomAnswer: false,
    required: true,
  },
  {
    id: "count",
    header: "Count",
    question: "How many?",
    options: [],
    required: false,
    valueType: "integer",
  },
];

it.live("keeps a tool's form open for the user when an answer does not fit it", () =>
  withAskingAgent(
    ({ delivered }) =>
      Effect.gen(function* () {
        const byAgent = yield* Effect.flip(agentAnswers("agent", { tiers: ["a"] }));
        assert(byAgent._tag === "OrchestratorDispatchError");
        assert.equal(byAgent.cause, USER_ONLY_QUESTION_NOTE);

        const unfit: ReadonlyArray<RespondCommand["answers"]> = [
          { tiers: ["a", "b", "c"], count: "1" },
          { tiers: [], count: "1" },
          { tiers: ["z"], count: "1" },
          { tiers: ["a"], count: "one" },
          { count: "1" },
          undefined,
        ];
        for (const [index, answers] of unfit.entries()) {
          yield* Effect.flip(answerFromOlderApp(`unfit-${index}`, answers));
          assert.equal((yield* askedItem).status, "waiting");
        }
        yield* answerFromOlderApp("fits", { tiers: ["a", "b"], count: "" });
        assert.deepEqual((yield* Queue.take(delivered)).answers, { tiers: ["a", "b"], count: "" });
        assert.equal((yield* askedItem).status, "completed");
      }),
    { questions: TIERS, toolForm: { server: "Practice tool", message: "Pick some" } },
  ),
);

it.live("keeps an agent's question open when too many options are picked", () =>
  withAskingAgent(
    ({ delivered }) =>
      Effect.gen(function* () {
        yield* Effect.flip(answerFromOlderApp("too-many", { tiers: ["a", "b", "c"] }));
        assert.equal((yield* askedItem).status, "waiting");
        yield* answerFromOlderApp("fits", { tiers: ["c"] });
        assert.deepEqual((yield* Queue.take(delivered)).answers, { tiers: ["c"] });
      }),
    { questions: TIERS },
  ),
);

it.live("asks again for a secret of the wrong kind instead of using it up", () =>
  withAskingAgent(
    ({ delivered }) =>
      Effect.gen(function* () {
        const refused = yield* Effect.flip(answerFromNewApp({ pin: "not a number" }));
        assert.equal(refused.reason, "answer_refused");
        assert.equal((yield* askedItem).status, "waiting");
        assert.isEmpty(yield* storedAnswers);
        yield* answerFromNewApp({ pin: "4711" });
        assert.isTrue((yield* Queue.take(delivered)).answers?.pin === "4711");
      }),
    {
      questions: [
        {
          id: "pin",
          header: "PIN",
          question: "Which PIN?",
          options: [],
          secret: true,
          valueType: "integer",
        },
      ],
      toolForm: { server: "Practice tool", message: "Sign in" },
    },
  ),
);
