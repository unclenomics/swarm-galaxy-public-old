import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { asLaunchingThread } from "@t3tools/client-runtime/state/thread-inbox";
import { threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import type { SidebarRowLayout } from "@t3tools/client-runtime/thread-row-layout";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import {
  AlarmClockOffIcon,
  ArchiveRestoreIcon,
  CheckIcon,
  Columns2Icon,
  PinIcon,
  PinOffIcon,
  Undo2Icon,
} from "lucide-react";
import {
  type ComponentProps,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  memo,
  type MouseEvent,
  type ReactNode,
  useState,
} from "react";

import { useQuietThreadShell } from "../../state/entities";
import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import {
  resolveSidebarThreadStatus,
  SidebarThreadRow,
  type SidebarSweepAction,
  SnoozeWakeLabel,
} from "../sidebar/SidebarThreadRow";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ChatSlotButtons } from "./ChatSlotButtons";
import { shownChatTitle, type GalaxyOpenPlace } from "./GalaxyChatList.logic";
import type { ChatRename } from "./GalaxyChatListActions";
import type { ChatListScope } from "./GalaxyChatListData";
import { CHAT_DROP_ATTRIBUTE } from "./GalaxyChatListDrag";

/** One line per chat. The hover card holds what is left out here. */
export const CHAT_ROW_LAYOUT: SidebarRowLayout = {
  top: [
    { id: "agents", form: null, key: "agents" },
    { id: "title", form: null, key: "title" },
    { id: "subagents", form: null, key: "subagents" },
    { id: "pullRequest", form: null, key: "pullRequest" },
    { id: "time", form: null, key: "time" },
  ],
  middle: [],
  bottom: [],
  hidden: [
    { id: "projectIcon", form: null, key: "projectIcon" },
    { id: "projectName", form: null, key: "projectName" },
    { id: "environment", form: "compact", key: "environment" },
    { id: "branch", form: null, key: "branch" },
    { id: "terminals", form: null, key: "terminals" },
    { id: "issues", form: null, key: "issues" },
    { id: "spacer", form: null, key: "spacer" },
  ],
  keepLines: [],
};
/** With several computers, a small icon says which one the chat is on. */
const ROW_LAYOUT_WITH_COMPUTER: SidebarRowLayout = {
  ...CHAT_ROW_LAYOUT,
  top: CHAT_ROW_LAYOUT.top.toSpliced(2, 0, {
    id: "environment",
    form: "compact",
    key: "environment",
  }),
  hidden: CHAT_ROW_LAYOUT.hidden.filter((token) => token.id !== "environment"),
};

type RowSection = "pinned" | "active" | "working" | "snoozed" | "settled" | "archived";
type T3RowProps = ComponentProps<typeof SidebarThreadRow>;

/** What a row can do. Each stays the same function, so a change to one chat renders one row. */
export interface ChatRowHandlers {
  readonly onClick: (event: MouseEvent, threadRef: ScopedThreadRef) => void;
  readonly onOpen: (threadRef: ScopedThreadRef, place: GalaxyOpenPlace) => void;
  readonly onContextMenu: (
    threadRef: ScopedThreadRef,
    point: { readonly x: number; readonly y: number },
    source: ContextMenuSource,
  ) => void;
  readonly onPin: (threadRef: ScopedThreadRef) => void;
  readonly onUnpin: (threadRef: ScopedThreadRef) => void;
  readonly onSettle: (threadRef: ScopedThreadRef) => void;
  readonly onUnsettle: (threadRef: ScopedThreadRef) => void;
  readonly onSnooze: T3RowProps["onSnooze"];
  readonly onWake: (threadRef: ScopedThreadRef) => void;
  readonly onUnarchive: (threadRef: ScopedThreadRef) => void;
  readonly onSweepStart: T3RowProps["onActionSweepStart"];
  readonly onAcknowledgeWoke: T3RowProps["onAcknowledgeWoke"];
  readonly onFileDrop: NonNullable<T3RowProps["onFileDropThreads"]>;
  readonly onPress: (event: { readonly target: EventTarget }) => void;
  readonly onDragStart: (event: DragEvent, threadRef: ScopedThreadRef) => void;
  readonly onDragEnd: () => void;
}

const NO_PROVIDERS: T3RowProps["providerEntryByInstanceId"] = new Map();
const readFalse = () => false;

function RowTool({
  label,
  onClick,
  onPointerDown,
  children,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly onPointerDown?: ((event: PointerEvent) => void) | undefined;
  readonly children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      side="bottom"
      label={label}
      render={
        <button
          type="button"
          // The keyboard has the same actions in the row's menu, so Tab goes from chat to chat.
          tabIndex={-1}
          aria-label={label}
          className="inline-flex size-6 cursor-pointer items-center justify-center rounded-xs text-(--ink-secondary) hover:bg-(--accent-15) hover:text-(--accent-80)"
          onClick={onClick}
          onPointerDown={
            onPointerDown
              ? (event) => {
                  if (event.isPrimary && event.button === 0) onPointerDown(event.nativeEvent);
                }
              : undefined
          }
        >
          {children}
        </button>
      }
    />
  );
}

/** The actions used most, over the row the pointer is on. */
function RowTools({
  threadRef,
  section,
  pinned,
  handlers,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly section: RowSection;
  readonly pinned: boolean;
  readonly handlers: ChatRowHandlers;
}) {
  const gt = useGT();
  const sweep = (action: SidebarSweepAction) => (event: PointerEvent) =>
    handlers.onSweepStart(threadRef, action, event);
  return (
    <span
      data-chat-row-tools=""
      className="pointer-events-none absolute inset-y-0 end-1 z-20 flex items-center gap-0.5 [&_button]:pointer-events-auto"
    >
      {section !== "archived" ? (
        <RowTool label={gt`Open beside`} onClick={() => handlers.onOpen(threadRef, "beside")}>
          <Columns2Icon className="size-3.5" aria-hidden />
        </RowTool>
      ) : null}
      {section === "archived" ? (
        <RowTool
          label={gt({ context: "verb, take the chat out of the archive" })`Bring back`}
          onClick={() => handlers.onUnarchive(threadRef)}
        >
          <ArchiveRestoreIcon className="size-3.5" aria-hidden />
        </RowTool>
      ) : (
        <RowTool
          label={pinned ? gt`Unpin` : gt({ context: "verb, keep a chat at the top" })`Pin`}
          onClick={() => (pinned ? handlers.onUnpin : handlers.onPin)(threadRef)}
        >
          {pinned ? (
            <PinOffIcon className="size-3.5" aria-hidden />
          ) : (
            <PinIcon className="size-3.5" aria-hidden />
          )}
        </RowTool>
      )}
      {section === "archived" ? null : section === "settled" ? (
        <RowTool
          label={gt`Un-settle`}
          onClick={() => handlers.onUnsettle(threadRef)}
          onPointerDown={sweep("unsettle")}
        >
          <Undo2Icon className="size-3.5" aria-hidden />
        </RowTool>
      ) : section === "snoozed" ? (
        <RowTool
          label={gt({ context: "verb, end a chat's snooze" })`Wake`}
          onClick={() => handlers.onWake(threadRef)}
          onPointerDown={sweep("unsnooze")}
        >
          <AlarmClockOffIcon className="size-3.5" aria-hidden />
        </RowTool>
      ) : (
        <RowTool
          label={gt({ context: "verb, put a finished chat away" })`Settle`}
          onClick={() => handlers.onSettle(threadRef)}
          onPointerDown={sweep("settle")}
        >
          <CheckIcon className="size-3.5" aria-hidden />
        </RowTool>
      )}
    </span>
  );
}

/** T3's own thread row on one line, with the number of its pane and the actions used most. */
export const GalaxyChatListRow = memo(function GalaxyChatListRow({
  thread: listed,
  section,
  now,
  isActive,
  pane,
  indented,
  parentRow,
  drop,
  dragged,
  sweepAction,
  jumpLabel,
  lookups,
  timestampFormat,
  ticketNames,
  editing,
  rename,
  handlers,
  revealRef,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly section: RowSection;
  readonly now: string;
  readonly isActive: boolean;
  /** Its place among the open chats, or null when it is not open. */
  readonly pane: number | null;
  /** Under the heading of its group. */
  readonly indented: boolean;
  readonly parentRow: string | undefined;
  readonly drop: "before" | "after" | "into" | null;
  readonly dragged: boolean;
  readonly sweepAction: SidebarSweepAction | null;
  readonly jumpLabel: string | null;
  readonly lookups: ChatListScope["lookups"];
  readonly timestampFormat: TimestampFormat;
  readonly ticketNames: ReadonlyMap<string, string> | undefined;
  /** The title in the edit field, or null while the row is not being renamed. */
  readonly editing: string | null;
  readonly rename: Pick<ChatRename, "start" | "change" | "cancel" | "commit">;
  readonly handlers: ChatRowHandlers;
  readonly revealRef: T3RowProps["revealRef"];
}) {
  const gt = useGT();
  const threadRef = scopeThreadRef(listed.environmentId, listed.id);
  const key = scopedThreadKey(threadRef);
  // Reads only this chat, so a word of streamed text in one chat does not render the others.
  const live = useQuietThreadShell(section === "archived" ? null : threadRef);
  const thread = live === null ? listed : listed.runtime !== null ? asLaunchingThread(live) : live;
  const visitedHere = useUiStateStore((state) => state.threadLastVisitedAtById[key]);
  const wokeAt = threadWokeAt(thread, { now });
  const { status, topStatus } = resolveSidebarThreadStatus(
    thread,
    resolveThreadLastVisitedAt(thread.lastVisitedAt, visitedHere),
    wokeAt,
    gt,
  );
  const [pointed, setPointed] = useState(false);
  const projectKey = `${thread.environmentId}:${thread.projectId}` as const;
  const title = shownChatTitle(thread.title, ticketNames);
  const isEditing = editing !== null;
  const snoozedUntil = section === "snoozed" ? (thread.snoozedUntil ?? null) : null;
  const statusName =
    topStatus?.icon === "done" || topStatus?.icon === "woke" ? topStatus.icon : status;

  return (
    <div
      role="listitem"
      // oxlint-disable-next-line shadcn/no-unknown-classes -- styled in ./GalaxyChatList.css
      className="galaxy-chat-row"
      data-galaxy-chat={key}
      data-chat-section={section}
      data-chat-status={statusName}
      data-chat-active={isActive ? "" : undefined}
      data-chat-pane={pane ?? undefined}
      data-chat-indented={indented ? "" : undefined}
      data-chat-pointed={pointed && !isEditing ? "" : undefined}
      data-chat-dragged={dragged ? "" : undefined}
      data-chat-drop-edge={drop ?? undefined}
      {...{ [CHAT_DROP_ATTRIBUTE]: key }}
      style={pane === null ? undefined : ({ "--chat-pane": `"${pane}"` } as CSSProperties)}
      draggable={section !== "archived" && !isEditing}
      onPointerDownCapture={handlers.onPress}
      onDragStart={(event) => handlers.onDragStart(event, threadRef)}
      onDragEnd={handlers.onDragEnd}
      onPointerEnter={(event) => setPointed(event.pointerType !== "touch")}
      onPointerLeave={() => setPointed(false)}
      onMouseDown={(event) => {
        // Without this the middle button scrolls the list.
        if (event.button === 1) event.preventDefault();
      }}
      onAuxClick={(event) => {
        if (event.button !== 1 || section === "archived") return;
        event.preventDefault();
        handlers.onOpen(threadRef, "beside");
      }}
      onKeyDownCapture={(event: KeyboardEvent) => {
        if (event.key !== "Enter" || !event.shiftKey || isEditing) return;
        event.preventDefault();
        event.stopPropagation();
        handlers.onOpen(threadRef, "beside");
      }}
    >
      {pane === null ? null : (
        <span className="sr-only">{gt`Open as chat ${{ number: pane }}`}</span>
      )}
      <ul role="presentation" className="contents">
        <SidebarThreadRow
          thread={title === thread.title ? thread : { ...thread, title }}
          variant="card"
          layout={
            lookups.environmentLabelById.size > 1 ? ROW_LAYOUT_WITH_COMPUTER : CHAT_ROW_LAYOUT
          }
          section={section === "archived" ? undefined : section}
          navigationParent={parentRow}
          variantAction={
            section === "snoozed"
              ? "unsnooze"
              : section === "settled" || section === "archived"
                ? "unsettle"
                : "settle"
          }
          // This list draws its own buttons over the row.
          settlementSupported={false}
          snoozeSupported={false}
          pinningSupported
          multiplePullRequestsSupported={section !== "archived"}
          isPinned={thread.pinnedAt != null}
          dropVerb={null}
          dragOverPinned={false}
          sweepAction={sweepAction}
          snoozedUntil={snoozedUntil}
          wokeAt={wokeAt}
          isActive={isActive}
          revealRef={isActive ? revealRef : undefined}
          isRouteThread={isActive}
          readOpensPullRequestsInRightPanel={readFalse}
          jumpLabel={jumpLabel}
          environmentLabel={lookups.environmentLabelById.get(thread.environmentId) ?? null}
          environmentMachine={lookups.environmentMachineById.get(thread.environmentId) ?? "server"}
          project={lookups.projectByKey.get(projectKey) ?? null}
          projectIconFallbacks={lookups.projectIconFallbacksByKey.get(projectKey)}
          projectDisplayName={lookups.projectDisplayNameByKey.get(projectKey) ?? null}
          providerEntryByInstanceId={
            lookups.providerEntriesByEnvironment.get(thread.environmentId) ?? NO_PROVIDERS
          }
          timestampFormat={timestampFormat}
          onThreadClick={handlers.onClick}
          onThreadActivate={(ref) => handlers.onOpen(ref, "here")}
          onStartRename={rename.start}
          onRenameTitleChange={rename.change}
          onCommitRename={rename.commit}
          onCancelRename={rename.cancel}
          isRenaming={isEditing}
          renamingTitle={editing ?? ""}
          onContextMenu={handlers.onContextMenu}
          onSettle={handlers.onSettle}
          onActionSweepStart={handlers.onSweepStart}
          onUnsettle={handlers.onUnsettle}
          onSnooze={handlers.onSnooze}
          onUnsnooze={handlers.onWake}
          onUnpin={handlers.onUnpin}
          onAcknowledgeWoke={handlers.onAcknowledgeWoke}
          onFileDropThreads={section === "archived" ? undefined : handlers.onFileDrop}
        />
      </ul>
      {snoozedUntil !== null ? (
        <span
          // oxlint-disable-next-line shadcn/no-unknown-classes -- styled in ./GalaxyChatList.css
          className="galaxy-chat-wake"
        >
          <span className="sr-only">{gt`Snoozed until`} </span>
          <SnoozeWakeLabel snoozedUntil={snoozedUntil} />
        </span>
      ) : null}
      {pointed && !isEditing && !dragged && sweepAction === null && section !== "archived" ? (
        <ChatSlotButtons thread={threadRef} />
      ) : null}
      {pointed && !isEditing && sweepAction === null ? (
        <RowTools
          threadRef={threadRef}
          section={section}
          pinned={thread.pinnedAt != null}
          handlers={handlers}
        />
      ) : null}
    </div>
  );
});
