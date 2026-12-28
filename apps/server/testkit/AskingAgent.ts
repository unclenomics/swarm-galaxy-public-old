// A running agent that asks the user something, for tests of what happens to the answer.
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  type ProviderSessionId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2TurnItem,
  OrchestrationV2UserInputQuestion,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";

import * as EventSink from "../src/orchestration-v2/EventSink.ts";
import * as Orchestrator from "../src/orchestration-v2/Orchestrator.ts";
import { type CapturedTurn, makeCapturingCodexAdapter } from "./CapturingCodexAdapter.ts";

export const PRACTICE_KEY = "practice-key-for-tests-only-9137";
export const askingThreadId = ThreadId.make("thread-private-question");
export const askedRequestId = RuntimeRequestId.make("request-private-question");
export const askedItemId = TurnItemId.make("turn-item:private-question");
export const askingProjectId = ProjectId.make("project-1");
export const askingModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
};

export type DeliveredAnswer = Parameters<
  ProviderAdapter.ProviderAdapterSessionRuntime["respondToRuntimeRequest"]
>[0];

type ToolForm = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "user_input_request" }
>["toolForm"];

export const KEY_AND_REGION: ReadonlyArray<OrchestrationV2UserInputQuestion> = [
  { id: "key", header: "Key", question: "Which key?", options: [], secret: true },
  { id: "region", header: "Region", question: "Which region?", options: [] },
];

/** Its turn never ends, and `delivered` gets each answer as the agent reads it. */
export const makeAskingAgent = Effect.gen(function* () {
  const delivered = yield* Queue.unbounded<DeliveredAnswer>();
  const started = yield* Deferred.make<ProviderSessionId>();
  const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
  const capturing = makeCapturingCodexAdapter(turns, {
    response: "Done",
    modelSelection: askingModelSelection,
    holdTurn: Effect.never,
  });
  const adapter = {
    ...capturing,
    openSession: (input) =>
      capturing.openSession(input).pipe(
        Effect.map((session) => ({
          ...session,
          startTurn: (turn) =>
            session
              .startTurn(turn)
              .pipe(Effect.andThen(Deferred.succeed(started, input.providerSessionId))),
          respondToRuntimeRequest: (response) =>
            Queue.offer(delivered, response).pipe(Effect.asVoid),
        })),
      ),
  } satisfies ProviderAdapter.ProviderAdapter["Service"];
  return { adapter, delivered, started };
});

/** Starts the agent's turn and has it ask. `settle` runs work a test's runtime leaves queued. */
export const startAsking = Effect.fn("startAsking")(function* (input: {
  readonly started: Deferred.Deferred<ProviderSessionId>;
  readonly settle?: Effect.Effect<void>;
  readonly questions?: ReadonlyArray<OrchestrationV2UserInputQuestion>;
  readonly toolForm?: ToolForm;
}) {
  const threadId = askingThreadId;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const events = yield* EventSink.EventSinkV2;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create"),
    createdBy: "user",
    creationSource: "web",
    threadId,
    projectId: askingProjectId,
    title: "Deploy",
    modelSelection: askingModelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
  });
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make("send"),
    createdBy: "user",
    creationSource: "web",
    threadId,
    messageId: MessageId.make("message-1"),
    text: "Deploy it",
    attachments: [],
    modelSelection: askingModelSelection,
    dispatchMode: { type: "start_immediately" },
  });
  yield* input.settle ?? Effect.void;
  const providerSessionId = yield* Deferred.await(input.started);
  const runId = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!.id;
  const now = yield* DateTime.now;
  const nodeId = NodeId.make("node-private-question");
  yield* events.write({
    commandId: CommandId.make("ask"),
    events: [
      {
        id: EventId.make("ask:node"),
        type: "node.updated",
        threadId,
        nodeId,
        occurredAt: now,
        payload: {
          id: nodeId,
          threadId,
          runId,
          parentNodeId: null,
          rootNodeId: nodeId,
          kind: "user_input_request",
          status: "waiting",
          countsForRun: false,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: askedRequestId,
          checkpointScopeId: null,
          startedAt: now,
          completedAt: null,
        },
      },
      {
        id: EventId.make("ask:request"),
        type: "runtime-request.updated",
        threadId,
        nodeId,
        occurredAt: now,
        payload: {
          id: askedRequestId,
          nodeId,
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "user_input",
          status: "pending",
          responseCapability: { type: "live", providerSessionId },
          createdAt: now,
          resolvedAt: null,
        },
      },
      {
        id: EventId.make("ask:item"),
        type: "turn-item.updated",
        threadId,
        nodeId,
        occurredAt: now,
        payload: {
          id: askedItemId,
          type: "user_input_request",
          threadId,
          runId,
          nodeId,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 0,
          status: "waiting",
          title: null,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          requestId: askedRequestId,
          questions: [...(input.questions ?? KEY_AND_REGION)],
          ...(input.toolForm === undefined ? {} : { toolForm: input.toolForm }),
        },
      },
    ],
  });
  return { runId };
});
