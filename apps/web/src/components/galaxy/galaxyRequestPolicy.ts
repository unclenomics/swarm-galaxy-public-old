import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import type {
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";

// Review new protocol members explicitly, even if they do not end in "_request".
// An unknown runtime kind must never enter T3's default approval branch.
const runtime = {
  command: "approval",
  "file-read": "approval",
  "file-change": "approval",
  permission: "approval",
  "mcp-elicitation": "approval",
  user_input: "question",
  dynamic_tool_call: "internal",
  auth_refresh: "recover",
} as const satisfies Record<
  OrchestrationV2RuntimeRequest["kind"],
  "approval" | "question" | "internal" | "recover"
>;

const items = {
  approval_request: "approval",
  user_input_request: "question",
  secret_request: "card",
  feedback_request: "card",
  link_request: "card",
  handoff_request: "card",
  system_notice: "notice",
  run_interrupt_request: "notice",
  run_interrupt_result: "notice",
  notification: "notice",
  proposed_plan: "notice",
  error: "notice",
  user_message: "other",
  assistant_message: "other",
  reasoning: "other",
  todo_list: "other",
  file_change: "other",
  command_execution: "other",
  file_search: "other",
  web_search: "other",
  checkpoint: "other",
  compaction: "other",
  handoff: "other",
  fork: "other",
  thread_created: "other",
  subagent: "other",
  dynamic_tool: "other",
} as const satisfies Record<
  OrchestrationV2TurnItem["type"],
  "approval" | "question" | "card" | "notice" | "other"
>;

export const isApproval = (kind: OrchestrationV2RuntimeRequest["kind"]) =>
  Object.hasOwn(runtime, kind) && runtime[kind] === "approval";

export function needsRecovery(item: ThreadStructure["turnItems"][number]) {
  if (item.type === "system_notice") return item.unsupportedRequest === true;
  return (
    !Object.hasOwn(items, item.type) &&
    (item.type.endsWith("_request") || item.status === "waiting")
  );
}

// The action, the visible row and the projection must agree, including after
// a fork, a bounded snapshot or switching environments during a reconnect.
export function actionableRequests(structure: ThreadStructure) {
  let incomplete = false;
  const local = structure.visibleTurnItems.filter(
    ({ item, sourceThreadId, visibility }) =>
      visibility === "local" &&
      sourceThreadId === structure.thread.id &&
      item.threadId === structure.thread.id,
  );
  const actions = local.flatMap(({ item }) =>
    item.type === "approval_request" || item.type === "user_input_request" ? [item] : [],
  );
  const runtimeRequests = structure.runtimeRequests.filter((request) => {
    if (request.status !== "pending" || request.kind === "dynamic_tool_call") return false;
    const item = actions.findLast((i) => i.requestId === request.id);
    const mode = request.responseCapability?.type;
    if (item && (mode === "live" || mode === "message" || mode === "not_resumable")) {
      if (
        isApproval(request.kind) &&
        item.type === "approval_request" &&
        item.requestKind === request.kind
      )
        return true;
      if (request.kind === "user_input" && item.type === "user_input_request") {
        const ids = new Set(item.questions.map((q) => q.id));
        if (ids.size === item.questions.length && ids.size > 0) return true;
      }
    }
    incomplete = true;
    return false;
  });
  return { runtimeRequests, turnItems: actions, local, incomplete };
}

export function validPrivateFields(
  item: Extract<OrchestrationV2TurnItem, { type: "secret_request" }>,
) {
  if (item.fields === undefined) return true;
  return (
    item.delivery === "file" &&
    item.fields.length > 0 &&
    new Set(item.fields.map((f) => f.name)).size === item.fields.length &&
    item.fields.every((f) => f.name.trim() !== "" && f.label.trim() !== "")
  );
}
