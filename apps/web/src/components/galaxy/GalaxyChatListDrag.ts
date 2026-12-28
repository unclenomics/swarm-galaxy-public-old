import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { type DragEvent, useRef, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { isElementOfAnyWindow } from "../../lib/ownerWindow";
import { readEnvironmentThreadGroupsEnabled } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import {
  planSidebarThreadDrop,
  resolveSidebarDropTarget,
  resolveSidebarReorderableThreadKeys,
  sidebarListItemId,
  type SidebarSection,
} from "../Sidebar.logic";
import {
  CHAT_DRAG_TYPE,
  chatKeyOf,
  chatListDropItems,
  encodeChatDrag,
  type ChatListSectionId,
} from "./GalaxyChatList.logic";
import type { ChatListActions } from "./GalaxyChatListActions";
import { chatOrderKeys, type ChatListScope, type ChatListThreads } from "./GalaxyChatListData";

/** Marks what a chat can be dropped on: `section:<id>` or the key of a row. */
export const CHAT_DROP_ATTRIBUTE = "data-chat-drop";

export type ChatDropPlan =
  | { readonly kind: "pin" | "unpin" | "settle" | "restore" }
  | {
      readonly kind: "place";
      readonly plan: Exclude<ReturnType<typeof planSidebarThreadDrop>, { readonly kind: "settle" }>;
      /** The group the chat joins, null to leave its group, absent to keep it. */
      readonly group?: ThreadGroup | null;
      readonly edge: "before" | "after";
    };

type DropList = Pick<
  ChatListThreads,
  "threads" | "partition" | "groupOutlines" | "groupOutlinesByGroup"
>;

/** The section a chat is listed in, as T3 sorted it. */
export function chatSectionOf(
  partition: ChatListThreads["partition"],
  key: string,
): SidebarSection | null {
  const has = (threads: ReadonlyArray<EnvironmentThreadShell>) =>
    threads.some((thread) => chatKeyOf(thread) === key);
  if (has(partition.pinnedThreads)) return "pinned";
  if (has(partition.activeThreads)) return "active";
  if (has(partition.workingThreads)) return "working";
  if (has(partition.snoozedThreads)) return "snoozed";
  return has(partition.settledThreads) ? "settled" : null;
}

/** What letting go of a chat over a section heading or a row does. Null when it changes nothing. */
export function planChatDrop(input: {
  readonly list: DropList;
  readonly scope: Pick<ChatListScope, "configuredEnvironmentIds" | "connectedEnvironmentIds">;
  readonly key: string;
  readonly over: string;
}): ChatDropPlan | null {
  const { list, scope, key, over } = input;
  const { partition } = list;
  const from = chatSectionOf(partition, key);
  const thread = list.threads.find((entry) => chatKeyOf(entry) === key);
  if (from === null || !thread || over === key) return null;
  if (!scope.connectedEnvironmentIds.includes(thread.environmentId)) return null;

  const heading = over.startsWith("section:")
    ? (over.slice("section:".length) as ChatListSectionId)
    : null;
  const to = heading ?? chatSectionOf(partition, over);
  if (to === "settled") return from === "settled" ? null : { kind: "settle" };
  if (to !== "pinned" && to !== "active") return null;
  // Work decides when these two change place, so only the pin moves a chat out of them.
  if (heading !== null || from === "working" || from === "snoozed") {
    if (to === "pinned") return thread.pinnedAt == null ? { kind: "pin" } : null;
    if (from === "pinned") return { kind: "unpin" };
    return from === "settled" || from === "snoozed" ? { kind: "restore" } : null;
  }

  const items = chatListDropItems(
    {
      pinned: partition.pinnedThreads,
      active: partition.activeThreads,
      settled: partition.settledThreads,
    },
    new Set(
      [...list.groupOutlines.values()]
        .filter((outline) => outline.collapsed)
        .map((outline) => outline.id),
    ),
  );
  const target = resolveSidebarDropTarget(items, key, over);
  if (target === null) return null;
  const keys = chatOrderKeys(list);
  const reorderable = resolveSidebarReorderableThreadKeys({
    threads: partition.visibleThreads,
    serverConfigs: scope.configuredEnvironmentIds,
    connectedEnvironmentIds: scope.connectedEnvironmentIds,
  });
  const pinnedOrder = partition.pinnedThreads.map(chatKeyOf);
  const activeOrder = partition.activeThreads.map(chatKeyOf);
  // An unpinned member of a pinned group is listed under Pinned. A drop there pins it.
  const source = from === "pinned" && thread.pinnedAt == null ? "active" : from;
  const plan = planSidebarThreadDrop({
    activeKey: key,
    activeSection: source,
    activePinned: thread.pinnedAt != null,
    activeSettled: thread.settledOverride === "settled",
    supportsSettlement: scope.configuredEnvironmentIds.has(thread.environmentId),
    target,
    pinnedOrder,
    pinnedKeysById: keys.pinned,
    reorderableKeys: reorderable,
    activeOrder,
    activeKeysById: keys.active,
  });
  if (plan.kind === "settle") return { kind: "settle" };
  // A pin with no key goes to the top of Pinned, and the chat's group would go with it.
  if (
    (from === "pinned" || target.group !== null) &&
    plan.kind === "pin" &&
    plan.orderKey === undefined
  ) {
    return null;
  }
  const joined = target.group === null ? null : list.groupOutlinesByGroup.get(target.group)?.group;
  const regroups =
    joined !== undefined &&
    target.group !== (thread.group?.id ?? null) &&
    (from === "pinned" || from === "active") &&
    reorderable.has(key) &&
    readEnvironmentThreadGroupsEnabled(thread.environmentId);
  if (plan.kind === "none") {
    // Only a drop that keeps the order can change the group with no order to write.
    const order = target.section === "pinned" ? target.pinnedOrder : target.activeOrder;
    const current = target.section === "pinned" ? pinnedOrder : activeOrder;
    if (
      !regroups ||
      target.section !== source ||
      target.heir !== undefined ||
      order.length !== current.length ||
      order.some((entry, index) => entry !== current[index])
    ) {
      return null;
    }
  }
  const indexOf = (id: string) => items.findIndex((item) => sidebarListItemId(item) === id);
  return {
    kind: "place",
    plan,
    ...(regroups ? { group: joined } : {}),
    edge: indexOf(key) < indexOf(over) ? "after" : "before",
  };
}

/** Drags chats within the list, and out of it onto an open pane. */
export function useChatListDrag(input: {
  readonly list: ChatListThreads;
  readonly scope: ChatListScope;
  readonly actions: ChatListActions;
}) {
  const gt = useGT();
  const { list, scope, actions } = input;
  const setThreadGroup = useOrchestrationCommand(threadEnvironment.setGroup, {
    reportFailure: false,
  });
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  // Pressing a button in a row starts a sweep or a click, never a drag of the row.
  const pressedControl = useRef(false);

  const planOver = (id: string) =>
    dragKey === null ? null : planChatDrop({ list, scope, key: dragKey, over: id });
  const plan = over === null ? null : planOver(over);
  const dropIdOf = (event: DragEvent) =>
    isElementOfAnyWindow(event.target)
      ? (event.target.closest(`[${CHAT_DROP_ATTRIBUTE}]`)?.getAttribute(CHAT_DROP_ATTRIBUTE) ??
        null)
      : null;
  const end = () => {
    setDragKey(null);
    setOver(null);
  };

  const place = async (
    thread: EnvironmentThreadShell,
    drop: Extract<ChatDropPlan, { kind: "place" }>,
  ) => {
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    const { plan: placed } = drop;
    if (placed.kind === "move-active") {
      if (placed.unpin && !actions.report(await actions.unpinThread(ref), gt`Failed to unpin chat`))
        return;
      if (
        placed.unsettle &&
        !actions.report(await actions.unsettleThread(ref), gt`Failed to un-settle chat`)
      )
        return;
      if (
        placed.unsnooze &&
        !actions.report(await actions.unsnoozeThread(ref), gt`Failed to wake chat`)
      )
        return;
    } else if (placed.kind === "pin") {
      const pinned = await actions.pinThread(
        ref,
        placed.orderKey === undefined ? {} : { orderKey: placed.orderKey },
      );
      if (!actions.report(pinned, gt`Failed to pin chat`)) return;
    }
    const writes =
      placed.kind === "none"
        ? []
        : placed.kind === "pin"
          ? placed.extraAssignments
          : placed.assignments;
    for (const { id, orderKey } of writes) {
      const moved = list.threads.find((entry) => chatKeyOf(entry) === id);
      if (!moved) continue;
      const movedRef = scopeThreadRef(moved.environmentId, moved.id);
      const written = await (placed.kind === "move-active"
        ? actions.reorderActiveThread(movedRef, orderKey)
        : // An unpinned member of a pinned group has no key to reorder. The key pins it.
          moved.pinnedAt == null
          ? actions.pinThread(movedRef, { orderKey })
          : actions.reorderPinnedThread(movedRef, orderKey));
      if (!actions.report(written, gt`Failed to move chat`)) return;
    }
    if (drop.group !== undefined) {
      actions.report(
        await setThreadGroup({
          environmentId: thread.environmentId,
          input: {
            threadId: thread.id,
            group: drop.group,
            expectedGroup: thread.group ?? null,
          },
        }),
        gt`Failed to change the chat's group`,
      );
    }
  };

  const apply = (drop: ChatDropPlan) => {
    const { selectedThreadKeys, clearSelection } = useThreadSelectionStore.getState();
    const picked = dragKey !== null && selectedThreadKeys.has(dragKey);
    const threads = list.threads.filter((thread) => {
      const key = chatKeyOf(thread);
      // Reordering is for one chat. Pin, settle and the rest take every picked chat along.
      return key === dragKey || (picked && drop.kind !== "place" && selectedThreadKeys.has(key));
    });
    if (threads.length === 0 || !actions.permit(threads)) return;
    if (threads.length > 1) clearSelection();
    if (drop.kind === "place") {
      void place(threads[0]!, drop);
      return;
    }
    if (drop.kind === "settle") {
      actions.settleMany(threads);
      return;
    }
    const refs = threads.map((thread) => scopeThreadRef(thread.environmentId, thread.id));
    if (drop.kind === "pin") {
      // Each pin goes to the top, so the last chat is pinned first.
      for (const [index, ref] of refs.toReversed().entries())
        if (threads.at(-1 - index)!.pinnedAt == null) actions.pin(ref);
      return;
    }
    if (drop.kind === "unpin") {
      const confirmation =
        refs.length > 1 ? actions.requestThreadsUnpinConfirmation(refs.length) : undefined;
      for (const ref of refs) actions.unpin(ref, confirmation);
      return;
    }
    for (const [index, ref] of refs.entries()) {
      if (threads[index]!.settledOverride === "settled") actions.unsettle(ref);
      else actions.wake(ref);
    }
  };

  const onPress = useStableCallback((event: { readonly target: EventTarget }) => {
    pressedControl.current =
      isElementOfAnyWindow(event.target) && event.target.closest("button, a, input") !== null;
  });
  const onDragStart = useStableCallback((event: DragEvent, threadRef: ScopedThreadRef) => {
    if (pressedControl.current) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.setData(CHAT_DRAG_TYPE, encodeChatDrag(threadRef));
    event.dataTransfer.effectAllowed = "move";
    setDragKey(scopedThreadKey(threadRef));
  });
  const onDragEnd = useStableCallback(end);

  return {
    dragging: dragKey !== null,
    dragKey,
    /** Where the drop lands: a line at an edge of the row, or a whole section. */
    over:
      plan === null || over === null
        ? null
        : plan.kind === "place"
          ? { id: over, edge: plan.edge }
          : {
              id: over.startsWith("section:")
                ? over
                : `section:${chatSectionOf(list.partition, over)}`,
              edge: "into" as const,
            },
    onPress,
    onDragStart,
    onDragEnd,
    listHandlers: {
      onDragOver: (event: DragEvent) => {
        if (dragKey === null) return;
        const id = dropIdOf(event);
        if (id !== over) setOver(id);
        if (id === null || planOver(id) === null) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      },
      onDragLeave: (event: DragEvent) => {
        const to = event.relatedTarget;
        if (!isElementOfAnyWindow(to) || !event.currentTarget.contains(to)) setOver(null);
      },
      onDrop: (event: DragEvent) => {
        const id = dropIdOf(event);
        const drop = id === null ? null : planOver(id);
        end();
        if (drop === null) return;
        event.preventDefault();
        apply(drop);
      },
    },
  };
}
export type ChatListDrag = ReturnType<typeof useChatListDrag>;
