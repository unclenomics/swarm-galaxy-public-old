import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";

import type { SidebarListItem, SidebarSection } from "../Sidebar.logic";

/** Where a chat picked in the list opens: in the active pane, in one next to it, or on its own. */
export type GalaxyOpenPlace = "here" | "beside" | "window";

export const CHAT_LIST_SECTIONS = [
  "drafts",
  "pinned",
  "active",
  "working",
  "snoozed",
  "settled",
  "archived",
] as const;
export type ChatListSectionId = (typeof CHAT_LIST_SECTIONS)[number];

/** Chats put away stay folded until the user opens them. */
export const CLOSED_AT_FIRST: ReadonlyArray<ChatListSectionId> = ["settled", "archived"];

export const CHAT_LIST_OWNERS = ["all", "yours", "workers"] as const;
export type ChatListOwner = (typeof CHAT_LIST_OWNERS)[number];

export function chatKeyOf(thread: Pick<EnvironmentThreadShell, "environmentId" | "id">): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

// A worker chat is named by codes in brackets, and the last one is its ticket.
const WORKER_TITLE = /^(?:\[[^[\]]+\]\s*){3,}$/;
const TICKET = /^[A-Z][A-Z0-9]*-\d+$/;

/** The ticket a worker chat works on, or null when its title names none. */
export function workerTicketOf(title: string): string | null {
  const trimmed = title.trim();
  if (!WORKER_TITLE.test(trimmed)) return null;
  const last = trimmed.slice(trimmed.lastIndexOf("[") + 1, trimmed.lastIndexOf("]")).trim();
  return TICKET.test(last) ? last : null;
}

export function isWorkerChat(thread: Pick<EnvironmentThreadShell, "title" | "source">): boolean {
  return thread.source.createdBy === "agent" || WORKER_TITLE.test(thread.title.trim());
}

export function isOwnedBy(
  thread: Pick<EnvironmentThreadShell, "title" | "source">,
  owner: ChatListOwner,
): boolean {
  return owner === "all" || isWorkerChat(thread) === (owner === "workers");
}

/** A worker chat shows its ticket's name, or the ticket number until the board sends the name. */
export function shownChatTitle(
  title: string,
  ticketNames: ReadonlyMap<string, string> | undefined,
): string {
  const ticket = workerTicketOf(title);
  return ticket === null ? title : ticketNames?.get(ticket)?.trim() || ticket;
}

const REQUEST_STATUSES: ReadonlySet<ThreadListStatus> = new Set([
  "approval",
  "input",
  "action",
  "request",
]);

export const isRequestStatus = (status: ThreadListStatus) => REQUEST_STATUSES.has(status);

/**
 * Puts the chats that wait for the user first. Everything else keeps T3's order, and a group moves
 * as one block, so its heading stays above its chats.
 */
export function liftChatsThatAsk<T extends Pick<EnvironmentThreadShell, "group">>(
  threads: ReadonlyArray<T>,
  asks: (thread: T) => boolean,
): ReadonlyArray<T> {
  const units: T[][] = [];
  for (const thread of threads) {
    const last = units.at(-1);
    if (last && thread.group && last[0]!.group?.id === thread.group.id) last.push(thread);
    else units.push([thread]);
  }
  const asking = units.filter((unit) => unit.some(asks));
  if (asking.length === 0) return threads;
  return [...asking, ...units.filter((unit) => !unit.some(asks))].flat();
}

/** What "Settle finished" puts away: chats in Active whose result was read and that wait for nothing. */
export function isReadAndFinished(
  thread: EnvironmentThreadShell,
  lastVisitedAt: string | undefined,
): boolean {
  if (thread.settledOverride === "settled" || thread.pinnedAt != null) return false;
  // The user turned settling off for this chat.
  if (thread.autoSettleDisabledAt != null) return false;
  if (thread.latestRun?.completedAt == null || threadRuntimeIsActive(thread.runtime)) return false;
  if (isThreadWorking(thread) || (thread.pendingBackgroundTasks?.length ?? 0) > 0) return false;
  const row = { ...thread, lastVisitedAt };
  return resolveThreadListRowStatus(row) === "ready" && !hasUnseenCompletion(row);
}

/**
 * The old list hid chats on this computer only. Each becomes a settled chat, which every device
 * sees. A chat that is working, or whose computer is away, keeps its key and is tried next time.
 */
export function planHiddenChatMigration(input: {
  readonly hidden: ReadonlyArray<string>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly writable: ReadonlySet<EnvironmentId>;
}): { readonly settle: ReadonlyArray<ScopedThreadRef>; readonly keep: ReadonlyArray<string> } {
  const threadByKey = new Map(input.threads.map((thread) => [chatKeyOf(thread), thread]));
  const settle: ScopedThreadRef[] = [];
  const keep: string[] = [];
  for (const key of new Set(input.hidden)) {
    const ref = parseScopedThreadKey(key);
    if (ref === null) continue;
    if (!input.writable.has(ref.environmentId)) {
      keep.push(key);
      continue;
    }
    const thread = threadByKey.get(key);
    // Gone, archived or already settled: nothing is left to hide.
    if (!thread || thread.archivedAt !== null || thread.settledOverride === "settled") continue;
    if (isThreadWorking(thread)) keep.push(key);
    else settle.push(ref);
  }
  return { settle, keep };
}

/** What a chat dragged out of the list carries, so a pane can open it. */
export const CHAT_DRAG_TYPE = "application/x-swarm-galaxy-chat";
const ChatDrag = Schema.fromJsonString(ScopedThreadRef);
const decodeChatDrag = Schema.decodeUnknownOption(ChatDrag);
const encodeChatDragRef = Schema.encodeSync(ChatDrag);

export const encodeChatDrag = (threadRef: ScopedThreadRef): string => encodeChatDragRef(threadRef);

export function readChatDrag(data: string): ScopedThreadRef | null {
  const decoded = decodeChatDrag(data);
  return decoded._tag === "Some" ? decoded.value : null;
}

/** The rows as T3's own drop rules read them: its order, its markers, its group headings. */
export function chatListDropItems(
  sections: Readonly<
    Record<
      Exclude<SidebarSection, "working" | "snoozed">,
      ReadonlyArray<Pick<EnvironmentThreadShell, "environmentId" | "id" | "group">>
    >
  >,
  closedGroups: ReadonlySet<string>,
): ReadonlyArray<SidebarListItem> {
  const rows = (section: "pinned" | "active" | "settled"): SidebarListItem[] => {
    let group: string | undefined;
    return sections[section].flatMap((thread): SidebarListItem[] => {
      const groupId = thread.group?.id;
      const heading = groupId !== undefined && groupId !== group;
      group = groupId;
      const closed = groupId !== undefined && closedGroups.has(`group:${section}:${groupId}`);
      return [
        ...(heading
          ? [
              {
                kind: "group" as const,
                key: `group:${section}:${groupId}`,
                section,
                group: groupId,
                ...(closed ? { collapsed: true as const } : {}),
              },
            ]
          : []),
        {
          kind: "thread",
          key: chatKeyOf(thread),
          section,
          ...(groupId === undefined ? {} : { group: groupId }),
          ...(closed ? { hidden: true as const } : {}),
        },
      ];
    });
  };
  return [
    { kind: "marker", marker: "pinned-header" },
    ...rows("pinned"),
    { kind: "marker", marker: "pinned-divider" },
    { kind: "marker", marker: "active-placeholder" },
    ...rows("active"),
    { kind: "marker", marker: "settled-header" },
    ...rows("settled"),
    { kind: "marker", marker: "settled-placeholder" },
  ];
}
