import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  effectiveSnoozed,
  hasUnseenRunFailure,
} from "@t3tools/client-runtime/state/thread-settled";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import {
  isShownUnderParent,
  resolveListedAncestorThreadRef,
  subagentRequest,
} from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE } from "@t3tools/contracts/orchestrationV2";
import {
  backgroundWorkHoldsCompletion,
  backgroundWorkNeedsUserAction,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

import { runtimeRequestRole } from "./galaxyRequestPolicy";

/** Why a chat waits for its user. A chat can have more than one reason, and still counts once. */
export type NeedsYouReason =
  /** A question, an approval or a form the agent sent. */
  | "request"
  /** Guest messages to send on or dismiss. */
  | "guest"
  /** Work only the user can finish, away from the app. */
  | "action"
  /** A plan to start. */
  | "plan"
  | "limit"
  /** Messages held back after a stop. */
  | "held"
  /** The agent does not react to Stop. */
  | "stop"
  /** The copy of the code could not be made. */
  | "setup";

/** The two the chat list only hints at. The chat itself has to confirm them. */
export type NeedsYouHint = "held" | "stop";

export interface NeedsYouChat {
  readonly key: string;
  readonly ref: ScopedThreadRef;
  readonly title: string;
  /** The listed chat this one works for, when it is a helper or a side chat. */
  readonly parent: { readonly ref: ScopedThreadRef; readonly title: string } | null;
  readonly reasons: ReadonlyArray<NeedsYouReason>;
  /** Since when it waits, in epoch milliseconds. */
  readonly since: number;
}

export interface NeedsYouInput {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  /** Keys of the tasks shown under a chat on another computer. */
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly nowMs: number;
  readonly confirmed: (ref: ScopedThreadRef, hint: NeedsYouHint) => boolean;
}

const refOf = (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">): ScopedThreadRef => ({
  environmentId: thread.environmentId,
  threadId: thread.id,
});

const parseTime = (at: string | null | undefined) => {
  const time = Date.parse(at ?? "");
  return Number.isNaN(time) ? null : time;
};

const endedAt = (thread: EnvironmentThreadShell) =>
  parseTime(thread.latestRun?.completedAt ?? thread.latestRun?.requestedAt) ??
  parseTime(thread.updatedAt) ??
  0;

/** Whether the limit is still to decide: not resumed by a timer and not put off. */
function limitIsOpen(thread: EnvironmentThreadShell): boolean {
  if (thread.runtime?.status !== "failed" || thread.runtime.lastErrorClass !== "usage_limit") {
    return false;
  }
  const recovery = thread.limitRecovery;
  return !(recovery?.runId === thread.latestRun?.runId && recovery?.autoResume === true);
}

function planIsReady(thread: EnvironmentThreadShell): boolean {
  return (
    thread.hasActionableProposedPlan &&
    thread.interactionMode === "plan" &&
    !thread.hasPendingUserInput &&
    !thread.hasPendingApprovals &&
    (thread.runtime === null || !isWorking(thread)) &&
    thread.latestRun?.completedAt != null &&
    !backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks)
  );
}

const WORKING: ReadonlySet<string> = new Set([
  "queued",
  "preparing",
  "starting",
  "running",
  "waiting",
]);
const isWorking = (thread: EnvironmentThreadShell) =>
  thread.source.activeRunId !== null || WORKING.has(thread.source.status);

/**
 * A helper asks its own chat first. Its question reaches the user once that chat is at rest, which
 * the chat list already works out for the helper's parent. Approvals and private cards always do.
 */
function helperAsksUser(
  thread: EnvironmentThreadShell,
  parent: EnvironmentThreadShell | undefined,
): boolean {
  if (thread.lineage.sideChat === true) return true;
  const request = subagentRequest(thread.source);
  if (request === null) return false;
  if (request === "approval" || parent === undefined) return true;
  return (
    thread.source.pendingRuntimeRequest?.userOnly === true ||
    backgroundWorkNeedsUserAction(thread.pendingBackgroundTasks) ||
    parent.pendingSubagentRequest === "user_input" ||
    (parent.pendingSubagentRequest === "approval" && !isWorking(parent))
  );
}

function reasonsOf(
  thread: EnvironmentThreadShell,
  asks: boolean,
  listed: boolean,
  confirmed: NeedsYouInput["confirmed"],
): { reasons: ReadonlyArray<NeedsYouReason>; since: number } {
  const reasons: NeedsYouReason[] = [];
  const times: number[] = [];
  const add = (reason: NeedsYouReason, at: number) => {
    reasons.push(reason);
    times.push(at);
  };
  const request = thread.source.pendingRuntimeRequest;
  if (asks && request !== null && runtimeRequestRole(request.kind) !== "internal") {
    add("request", request.createdAt.epochMilliseconds);
  }
  if (asks && backgroundWorkNeedsUserAction(thread.pendingBackgroundTasks)) {
    add("action", endedAt(thread));
  }
  if ((thread.pendingGuestMessageCount ?? 0) > 0) add("guest", endedAt(thread));
  // The rest is about the chat's own turns, which nobody looks after once it is put away.
  if (listed && thread.settledOverride !== "settled") {
    if (planIsReady(thread)) add("plan", endedAt(thread));
    if (limitIsOpen(thread)) add("limit", endedAt(thread));
    if (
      thread.source.status === "failed" &&
      thread.source.lastErrorCode === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE
    ) {
      add("setup", endedAt(thread));
    }
    if (
      thread.source.handoffBlocked === true &&
      thread.source.activeRunId === null &&
      confirmed(refOf(thread), "held")
    ) {
      add("held", endedAt(thread));
    }
    if (thread.source.latestRunStopRequested === true && confirmed(refOf(thread), "stop")) {
      add("stop", endedAt(thread));
    }
  }
  return { reasons, since: Math.min(...times) };
}

/** Every chat that waits for its user, helpers and side chats included. */
export function needsYouChats(input: NeedsYouInput): ReadonlyArray<NeedsYouChat> {
  const { threads, delegatedUnderParent, nowMs, confirmed } = input;
  const now = new Date(nowMs).toISOString();
  const byKey = new Map(threads.map((thread) => [threadKey(refOf(thread)), thread]));
  return threads.flatMap((thread) => {
    if (thread.archivedAt !== null || effectiveSnoozed(thread, { now })) return [];
    const ref = refOf(thread);
    const under = isShownUnderParent(ref, thread.lineage, delegatedUnderParent);
    const parentRef = under
      ? thread.delegatedFrom != null
        ? {
            environmentId: thread.delegatedFrom.environmentId,
            threadId: thread.delegatedFrom.threadId,
          }
        : thread.lineage.parentThreadId === null
          ? null
          : { environmentId: thread.environmentId, threadId: thread.lineage.parentThreadId }
      : null;
    const asks =
      !under || helperAsksUser(thread, parentRef ? byKey.get(threadKey(parentRef)) : undefined);
    const { reasons, since } = reasonsOf(thread, asks, !under, confirmed);
    if (reasons.length === 0) return [];
    const ancestor = under ? resolveListedAncestorThreadRef(ref, threads) : ref;
    const ancestorKey = threadKey(ancestor);
    const parent = ancestorKey === threadKey(ref) ? undefined : byKey.get(ancestorKey);
    return [
      {
        key: `chat:${threadKey(ref)}`,
        ref,
        title: thread.title,
        parent: parent === undefined ? null : { ref: ancestor, title: parent.title },
        reasons,
        since,
      },
    ];
  });
}

export interface FinishedChat {
  readonly key: string;
  readonly ref: ScopedThreadRef;
  readonly title: string;
  readonly failed: boolean;
  readonly endedAt: number;
}

/** Chats that ended since the user last looked, newest first. They never add to the count. */
export function finishedUnreadChats(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly waiting: ReadonlySet<string>;
  readonly nowMs: number;
}): ReadonlyArray<FinishedChat> {
  const now = new Date(input.nowMs).toISOString();
  return input.threads
    .flatMap((thread) => {
      const ref = refOf(thread);
      const key = threadKey(ref);
      if (
        thread.archivedAt !== null ||
        thread.settledOverride === "settled" ||
        input.waiting.has(`chat:${key}`) ||
        isShownUnderParent(ref, thread.lineage, input.delegatedUnderParent) ||
        isWorking(thread) ||
        backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks) ||
        effectiveSnoozed(thread, { now })
      ) {
        return [];
      }
      const failed = thread.latestRun?.status === "failed" && hasUnseenRunFailure(thread);
      if (!failed && !hasUnseenCompletion(thread)) return [];
      return [{ key, ref, title: thread.title, failed, endedAt: endedAt(thread) }];
    })
    .toSorted((left, right) => right.endedAt - left.endedAt);
}

export interface NeedsYouOrder {
  readonly key: string;
  /** When it closes by itself, or null when it stays open. */
  readonly closesAt: number | null;
  readonly since: number;
}

/** What closes soonest comes first, then what has waited longest. */
export function orderNeedsYou<T extends NeedsYouOrder>(entries: ReadonlyArray<T>): T[] {
  return entries.toSorted(
    (left, right) =>
      (left.closesAt ?? Number.POSITIVE_INFINITY) - (right.closesAt ?? Number.POSITIVE_INFINITY) ||
      left.since - right.since ||
      left.key.localeCompare(right.key),
  ) as T[];
}

/**
 * Keeps the cards that were on screen in the order they had, so the one being filled in does not
 * move. New ones still go in front of the first card that closes later.
 */
export function holdNeedsYouOrder<T extends NeedsYouOrder>(
  shown: ReadonlyArray<string>,
  ordered: ReadonlyArray<T>,
): ReadonlyArray<T> {
  const byKey = new Map(ordered.map((entry) => [entry.key, entry]));
  const held = shown.flatMap((key) => byKey.get(key) ?? []);
  const heldKeys = new Set(held.map((entry) => entry.key));
  const rank = new Map(ordered.map((entry, index) => [entry.key, index]));
  const next = [...held];
  for (const entry of ordered) {
    if (heldKeys.has(entry.key)) continue;
    const index = next.findIndex((other) => rank.get(other.key)! > rank.get(entry.key)!);
    next.splice(index === -1 ? next.length : index, 0, entry);
  }
  return next;
}
