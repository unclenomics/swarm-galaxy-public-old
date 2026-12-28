import { USER_ONLY_QUESTION_NOTE } from "../orchestration-v2/userOnlyQuestion.ts";

export const REMOTE_QUESTION_MESSAGE_PREFIX = "message:remote-question:";

export function remoteQuestionPrefix(taskId: string) {
  return `remote-question:${encodeURIComponent(taskId)}:`;
}

export function remoteQuestionMessagePrefix(taskId: string) {
  return `message:${remoteQuestionPrefix(taskId)}`;
}

export function remoteQuestionNotice(
  taskId: string,
  environmentId: string,
  threadId: string,
  requestId: string,
  /** Known only when the linked computer is new enough to say so. */
  userOnly: boolean,
) {
  if (userOnly) {
    return `Delegated task ${taskId} is blocked on a question. ${USER_ONLY_QUESTION_NOTE} Tell the user that thread ${threadId} on the linked computer ${environmentId} is waiting for them, and go on with what does not need it.`;
  }
  return `Delegated task ${taskId} is blocked on a question. Use t3_pending_request with ${JSON.stringify({ environmentId, threadId, requestId })} for both actions. Read it with action read. If still pending, answer with action respond when the answer follows from the task or the user's instructions. Otherwise ask the user first, unless it asks for a password, key or other secret: only the user can enter that, in that thread's own chat, so never ask for it here.`;
}
