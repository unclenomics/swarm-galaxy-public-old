// Questions no agent may answer: one that asks for a secret, and a connected tool's own form.
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";

/** What an agent is told about such a question, wherever it comes across one. */
export const USER_ONLY_QUESTION_NOTE =
  "Only the user can answer this, in the private form in that thread's own chat. Never answer it, and never ask for the value here.";

export function isUserOnlyQuestion(item: OrchestrationV2TurnItem | undefined): boolean {
  return (
    item?.type === "user_input_request" &&
    (item.toolForm !== undefined || item.questions.some((question) => question.secret === true))
  );
}
