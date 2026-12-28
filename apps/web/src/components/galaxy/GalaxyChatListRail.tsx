import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import { useGT } from "gt-react";
import { PanelLeftOpenIcon } from "lucide-react";
import type { MouseEvent } from "react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { resolveSidebarThreadStatus, SidebarProviderStack } from "../sidebar/SidebarThreadRow";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { chatKeyOf, shownChatTitle, type GalaxyOpenPlace } from "./GalaxyChatList.logic";
import type { ChatListScope, ChatListThreads } from "./GalaxyChatListData";

const NO_PROVIDERS = new Map<never, never>();

function RailChat({
  thread,
  now,
  pane,
  isActive,
  lookups,
  ticketNames,
  onClick,
  onContextMenu,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly now: string;
  readonly pane: number | null;
  readonly isActive: boolean;
  readonly lookups: ChatListScope["lookups"];
  readonly ticketNames: ReadonlyMap<string, string> | undefined;
  readonly onClick: (event: MouseEvent) => void;
  readonly onContextMenu: (event: MouseEvent) => void;
}) {
  const gt = useGT();
  const visitedHere = useUiStateStore((state) => state.threadLastVisitedAtById[chatKeyOf(thread)]);
  const { status, topStatus } = resolveSidebarThreadStatus(
    thread,
    resolveThreadLastVisitedAt(thread.lastVisitedAt, visitedHere),
    threadWokeAt(thread, { now }),
    gt,
  );
  const title = shownChatTitle(thread.title, ticketNames).trim() || gt`Untitled chat`;
  const label = topStatus ? `${title}, ${topStatus.label}` : title;
  return (
    <SharedTooltipTrigger
      side="right"
      label={label}
      render={
        <button
          type="button"
          aria-label={label}
          aria-current={isActive ? "page" : undefined}
          data-galaxy-chat={chatKeyOf(thread)}
          data-chat-status={
            topStatus?.icon === "done" || topStatus?.icon === "woke" ? topStatus.icon : status
          }
          // oxlint-disable-next-line shadcn/no-unknown-classes -- styled in ./GalaxyChatList.css
          className="galaxy-chat-rail-button"
          onClick={onClick}
          onAuxClick={(event) => {
            if (event.button === 1) onClick(event);
          }}
          onContextMenu={onContextMenu}
        >
          {pane ?? (
            <SidebarProviderStack
              thread={thread}
              providerEntryByInstanceId={
                lookups.providerEntriesByEnvironment.get(thread.environmentId) ?? NO_PROVIDERS
              }
            />
          )}
          {topStatus ? (
            <span
              // oxlint-disable-next-line shadcn/no-unknown-classes -- styled in ./GalaxyChatList.css
              className="galaxy-chat-rail-dot"
              aria-hidden
            />
          ) : null}
        </button>
      }
    />
  );
}

/** The list folded to icons: the open chats, then the ones that ask, then the rest. */
export function GalaxyChatListRail({
  list,
  openKeys,
  activeKey,
  lookups,
  ticketNames,
  onOpen,
  onContextMenu,
  onUnfold,
}: {
  readonly list: ChatListThreads;
  /** In pane order. */
  readonly openKeys: ReadonlyArray<string>;
  readonly activeKey: string | null;
  readonly lookups: ChatListScope["lookups"];
  readonly ticketNames: ReadonlyMap<string, string> | undefined;
  readonly onOpen: (threadRef: ScopedThreadRef, place: GalaxyOpenPlace) => void;
  readonly onContextMenu: (
    threadRef: ScopedThreadRef,
    point: { readonly x: number; readonly y: number },
    source: ContextMenuSource,
  ) => void;
  readonly onUnfold: (() => void) | undefined;
}) {
  const gt = useGT();
  const { partition } = list;
  const current = [
    ...partition.pinnedThreads,
    ...partition.activeThreads,
    ...partition.workingThreads,
  ];
  const threadByKey = new Map(list.threads.map((thread) => [chatKeyOf(thread), thread]));
  const open = openKeys.flatMap((key) => threadByKey.get(key) ?? []);
  const chats = new Set([...open, ...current.filter(list.asks), ...current]);
  return (
    <nav
      aria-label={gt`Chats`}
      data-galaxy-chat-rail=""
      className="flex min-h-0 w-13 flex-1 flex-col items-center gap-1.5 overflow-y-auto scrollbar-gutter-both py-2"
    >
      {onUnfold ? (
        <SharedTooltipTrigger
          side="right"
          label={gt`Show chat names`}
          render={
            <button
              type="button"
              aria-label={gt`Show chat names`}
              // oxlint-disable-next-line shadcn/no-unknown-classes -- styled in ./GalaxyChatList.css
              className="galaxy-chat-rail-button"
              onClick={onUnfold}
            >
              <PanelLeftOpenIcon className="size-4 rtl:-scale-x-100" aria-hidden />
            </button>
          }
        />
      ) : null}
      {[...chats].map((thread) => {
        const key = chatKeyOf(thread);
        const threadRef = scopeThreadRef(thread.environmentId, thread.id);
        const pane = openKeys.indexOf(key);
        return (
          <RailChat
            key={key}
            thread={thread}
            now={list.snoozeNow}
            pane={pane === -1 ? null : pane + 1}
            isActive={activeKey === key}
            lookups={lookups}
            ticketNames={ticketNames}
            onClick={(event) =>
              onOpen(threadRef, event.shiftKey || event.button === 1 ? "beside" : "here")
            }
            onContextMenu={(event) => {
              event.preventDefault();
              onContextMenu(
                threadRef,
                { x: event.clientX, y: event.clientY },
                contextMenuSourceOf(event),
              );
            }}
          />
        );
      })}
    </nav>
  );
}
