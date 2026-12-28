import { it, expect } from "vite-plus/test";
import * as Schema from "effect/Schema";
import {
  OrchestrationV2RpcSchemas,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadBoundedSnapshot,
  OrchestrationV2TurnItem,
  OrchestrationV2RuntimeRequest,
} from "@t3tools/contracts/orchestrationV2";

it("requires a decision for every turn type and runtime kind, including new names", () => {
  expect(OrchestrationV2TurnItem.members.map((m) => m.fields.type.literal).sort()).toEqual(
    [
      "notification",
      "user_message",
      "assistant_message",
      "reasoning",
      "proposed_plan",
      "todo_list",
      "user_input_request",
      "file_change",
      "command_execution",
      "file_search",
      "web_search",
      "approval_request",
      "checkpoint",
      "run_interrupt_request",
      "run_interrupt_result",
      "system_notice",
      "error",
      "compaction",
      "handoff",
      "fork",
      "thread_created",
      "subagent",
      "dynamic_tool",
      "secret_request",
      "feedback_request",
      "link_request",
      "handoff_request",
    ].sort(),
  );
  expect(
    OrchestrationV2RuntimeRequest.fields.kind.members.flatMap((m) => [...m.literals]).sort(),
  ).toEqual(
    [
      "command",
      "file-read",
      "file-change",
      "mcp-elicitation",
      "permission",
      "dynamic_tool_call",
      "user_input",
      "auth_refresh",
    ].sort(),
  );
});

it("retains only a safe notice on live events, snapshots with IDs, and paged history", () => {
  const decode = Schema.decodeUnknownSync(
    Schema.toCodecJson(OrchestrationV2RpcSchemas.subscribeThread.output),
  );
  const history = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2ThreadHistoryPage));
  const at = "2026-12-27T03:00:00.000Z";
  const future = {
    type: "sample_request",
    id: "item",
    threadId: "test",
    status: "waiting",
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    title: "PRIVATE_PAYLOAD",
    updatedAt: at,
    startedAt: null,
    completedAt: null,
    fields: ["PRIVATE_PAYLOAD"],
  };
  const projected = {
    position: 0,
    visibility: "local",
    sourceThreadId: "test",
    sourceItemId: 0,
    item: { ...future, id: 0 },
  };
  const result = decode({
    kind: "event",
    sequence: 1,
    event: {
      id: "e1",
      type: "turn-item.updated",
      threadId: "test",
      occurredAt: at,
      payload: future,
    },
  });
  const expected = {
    type: "system_notice",
    unsupportedRequest: true,
    status: "waiting",
    id: "item",
    threadId: "test",
  };
  expect(result).toMatchObject({ kind: "event", event: { payload: expected } });
  const page = history({
    snapshotSequence: 1,
    items: [structuredClone(projected)],
    nextCursor: null,
    hasMoreHistory: false,
    ids: ["item"],
  });
  expect(page.items[0]?.item).toMatchObject(expected);
  const projection = {
    thread: {
      createdBy: "user",
      creationSource: "web",
      id: "test",
      projectId: "project",
      title: "Sample",
      providerInstanceId: "codex",
      modelSelection: { instanceId: "codex", model: "sample" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "test" },
      forkedFrom: null,
      createdAt: at,
      updatedAt: at,
      archivedAt: null,
      deletedAt: null,
    },
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [{ ...future, id: 0 }],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [projected],
    updatedAt: at,
  };
  const bounded = Schema.decodeUnknownSync(
    Schema.toCodecJson(OrchestrationV2ThreadBoundedSnapshot),
  )({
    eventLogId: "log",
    snapshotSequence: 1,
    ids: ["item"],
    projection: structuredClone(projection),
    historyCursor: null,
    hasMoreHistory: false,
    latestLocalTurnOrdinal: null,
  });
  expect(bounded.projection.visibleTurnItems[0]?.item).toMatchObject(expected);
  const snapshot = decode({ kind: "snapshot", snapshotSequence: 1, ids: ["item"], projection });
  expect(snapshot).toMatchObject({
    projection: { visibleTurnItems: [{ item: expected }], turnItems: [expected] },
  });
  expect(JSON.stringify([result, page, snapshot, bounded])).not.toContain("PRIVATE_PAYLOAD");
});
