import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import type {
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";

/**
 * How each kind of request is drawn. Both maps are complete on purpose: a kind added to the
 * protocol does not compile until someone decides how the user sees it.
 */
export const RUNTIME_REQUEST_ROLES = {
  command: "approval",
  "file-read": "approval",
  "file-change": "approval",
  permission: "approval",
  "mcp-elicitation": "approval",
  user_input: "question",
  // Answered by the app itself.
  dynamic_tool_call: "internal",
  // The agent's own account. The provider's card asks for the sign-in.
  auth_refresh: "sign-in",
} as const satisfies Record<
  OrchestrationV2RuntimeRequest["kind"],
  "approval" | "question" | "internal" | "sign-in"
>;

export const TURN_ITEM_ROLES = {
  approval_request: "approval",
  user_input_request: "question",
  secret_request: "card",
  feedback_request: "card",
  link_request: "card",
  handoff_request: "card",
  // Asks only when it carries a sign-in or a request this app is too old for.
  system_notice: "notice",
  run_interrupt_request: "stop",
  proposed_plan: "plan",
  run_interrupt_result: "none",
  notification: "none",
  error: "none",
  user_message: "none",
  assistant_message: "none",
  reasoning: "none",
  todo_list: "none",
  file_change: "none",
  command_execution: "none",
  file_search: "none",
  web_search: "none",
  checkpoint: "none",
  compaction: "none",
  handoff: "none",
  fork: "none",
  thread_created: "none",
  subagent: "none",
  dynamic_tool: "none",
} as const satisfies Record<
  OrchestrationV2TurnItem["type"],
  "approval" | "question" | "card" | "notice" | "stop" | "plan" | "none"
>;

export type RuntimeRequestRole =
  | (typeof RUNTIME_REQUEST_ROLES)[keyof typeof RUNTIME_REQUEST_ROLES]
  | "unknown";

/** A kind from a newer server is "unknown", which never gets an Approve button. */
export const runtimeRequestRole = (kind: OrchestrationV2RuntimeRequest["kind"]) =>
  (Object.hasOwn(RUNTIME_REQUEST_ROLES, kind)
    ? RUNTIME_REQUEST_ROLES[kind]
    : "unknown") as RuntimeRequestRole;

export const isApproval = (kind: OrchestrationV2RuntimeRequest["kind"]) =>
  runtimeRequestRole(kind) === "approval";

/** A row that waits for the user in a form this app does not know. */
export function needsNewerApp(item: ThreadStructure["turnItems"][number]) {
  if (item.type === "system_notice") return item.unsupportedRequest === true;
  return (
    !Object.hasOwn(TURN_ITEM_ROLES, item.type) &&
    ((item as { type: string }).type.endsWith("_request") ||
      (item as { status: string }).status === "waiting")
  );
}
