import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import { useGT } from "gt-react";
import { Maximize2Icon, MessagesSquareIcon, Minimize2Icon, XIcon } from "lucide-react";
import {
  type DragEvent,
  type ReactNode,
  type SyntheticEvent,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { observeResize } from "../../lib/observeResize";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { cn } from "../../lib/utils";
import { setShownPaneThreads } from "../../shownPaneThreads";
import { useQuietThreadShell } from "../../state/entities";
import type { ThreadRouteTarget } from "../../threadRoutes";
import { useUiStateStore } from "../../uiStateStore";
import { sidebarProviderEntriesAtom } from "../Sidebar";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { addThreadContextInside } from "../chat/threadContextDrag";
import { resolveSidebarThreadStatus, ThreadTopStatusLabel } from "../sidebar/SidebarThreadRow";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { GalaxyPaneChat, GalaxyPaneTitle } from "./GalaxyPaneChat";
import { GalaxyPaneLines } from "./GalaxyPaneLines";
import { GalaxyPaneMoveMenu } from "./GalaxyPaneMoveMenu";
import { GalaxyPaneRelatives } from "./GalaxyPaneRelatives";
import { GalaxyPaneTicket } from "./GalaxyPaneTicket";
import {
  fitShares,
  GALAXY_PANE_LIMIT,
  paneBoxes,
  paneCapacity,
  paneColumns,
  type PaneShares,
  shapeKey,
} from "./galaxyPaneGrid";
import { type GalaxyPane, targetKey, visiblePanes } from "./galaxyPaneGroup";
import { galaxyPanes, useGalaxyPaneGroup, useGalaxyPaneStore } from "./galaxyPaneStore";
import type { GalaxyWindowId } from "./galaxyPaneWindows";
import type { GalaxyPaneActions } from "./useGalaxyPaneRoute";

/** A chat dragged from the list, as `{ environmentId, threadId }`. */
export const GALAXY_CHAT_DRAG_TYPE = "application/x-swarm-galaxy-chat";
const PANE_DRAG_TYPE = "application/x-swarm-galaxy-pane";

/** `moved` is an open chat from another window. */
type PaneDrag = "chat" | "pane" | "moved";

/** The window an open chat is dragged from, which its data only tells once it is dropped. */
let draggedFrom: { readonly windowId: GalaxyWindowId } | null = null;

function dragKindOf(event: DragEvent, windowId: GalaxyWindowId): PaneDrag | null {
  const { types } = event.dataTransfer;
  if (types.includes(PANE_DRAG_TYPE)) {
    return draggedFrom === null || draggedFrom.windowId === windowId ? "pane" : "moved";
  }
  return types.includes(GALAXY_CHAT_DRAG_TYPE) ? "chat" : null;
}

function draggedChat(event: DragEvent): ThreadRouteTarget | null {
  try {
    const { environmentId, threadId } = JSON.parse(
      event.dataTransfer.getData(GALAXY_CHAT_DRAG_TYPE),
    ) as Record<string, unknown>;
    const threadRef = parseScopedThreadKey(`${String(environmentId)}:${String(threadId)}`);
    return threadRef === null ? null : { kind: "server", threadRef };
  } catch {
    return null;
  }
}

function DropZone({
  label,
  className,
  onDrop,
}: {
  readonly label: string;
  readonly className?: string;
  readonly onDrop: (event: DragEvent) => void;
}) {
  const [over, setOver] = useState(false);
  return (
    <div
      data-galaxy-pane-drop=""
      className={cn(
        "flex min-w-0 items-center justify-center border-2 border-dashed border-(--accent-45) bg-(--bg-deck)/80 p-2 text-center text-sm font-semibold text-(--ink-secondary)",
        over && "border-(--accent-65) bg-(--accent-15) text-(--accent-80)",
        className,
      )}
      onDragEnter={() => setOver(true)}
      onDragLeave={() => setOver(false)}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      }}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onDrop(event);
      }}
    >
      {label}
    </div>
  );
}

function PaneButton({
  label,
  onClick,
  children,
  ...props
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
  readonly "data-galaxy-pane-close"?: "";
}) {
  return (
    <SharedTooltipTrigger
      side="bottom"
      label={label}
      render={
        <button
          type="button"
          // oxlint-disable-next-line shadcn/no-unknown-classes -- .ge-dock-btn selector is defined in ./galaxyTheme.css
          className="ge-dock-btn shrink-0"
          aria-label={label}
          onClick={onClick}
          {...props}
        >
          {children}
        </button>
      }
    />
  );
}

function ChatStatus({
  threadRef,
}: {
  readonly threadRef: Parameters<typeof useQuietThreadShell>[0];
}) {
  const gt = useGT();
  const thread = useQuietThreadShell(threadRef);
  const now = useNowMinute();
  const visitedAt = useUiStateStore((state) =>
    threadRef === null ? undefined : state.threadLastVisitedAtById[scopedThreadKey(threadRef)],
  );
  if (thread === null) return null;
  const { status, topStatus } = resolveSidebarThreadStatus(
    thread,
    resolveThreadLastVisitedAt(thread.lastVisitedAt, visitedAt),
    threadWokeAt(thread, { now }),
    gt,
  );
  return topStatus === null ? null : (
    <span className="shrink-0 text-xs tabular-nums">
      <ThreadTopStatusLabel topStatus={topStatus} status={status} thread={thread} />
    </span>
  );
}

function PaneBar({
  pane,
  number,
  active,
  alone,
  full,
  windowId,
  actions,
  onNewWindow,
  onMove,
}: {
  readonly pane: GalaxyPane;
  readonly number: number;
  readonly active: boolean;
  /** The only chat there is room for, so making it full size changes nothing. */
  readonly alone: boolean;
  readonly full: boolean;
  readonly windowId: GalaxyWindowId;
  readonly actions: GalaxyPaneActions;
  readonly onNewWindow?: (() => void) | undefined;
  readonly onMove: (windowId: GalaxyWindowId) => void;
}) {
  const gt = useGT();
  const threadRef = pane.target.kind === "server" ? pane.target.threadRef : null;
  const thread = useQuietThreadShell(threadRef);
  const instanceId = thread?.modelSelection.instanceId;
  const provider = useAtomValue(sidebarProviderEntriesAtom)
    .get(thread?.environmentId ?? "")
    ?.get(instanceId ?? "");
  const title = <GalaxyPaneTitle threadRef={threadRef} />;
  const toggleFull = () => actions.setFull(full ? null : pane.id);
  return (
    <div
      data-galaxy-pane-bar=""
      draggable
      className={cn(
        "flex h-8 shrink-0 cursor-grab items-center gap-1.5 border-b border-(--line-default) bg-(--bg-surface-2) pr-1 text-(--ink-primary) select-none",
        active && "border-(--accent-50) bg-(--accent-15)",
      )}
      onDoubleClick={(event) => {
        if (alone && !full) return;
        if (event.target instanceof Element && event.target.closest("button")) return;
        toggleFull();
      }}
      onDragStart={(event) => {
        draggedFrom = { windowId };
        event.dataTransfer.setData(PANE_DRAG_TYPE, pane.id);
        event.dataTransfer.effectAllowed = "move";
      }}
      onDragEnd={() => {
        draggedFrom = null;
      }}
    >
      <span
        className={cn(
          "flex h-full w-7 shrink-0 items-center justify-center bg-(--line-strong) font-(family-name:--ge-font-display) text-sm font-bold",
          active && "bg-(--th-accent) text-(--n-0)",
        )}
        aria-hidden="true"
      >
        {number}
      </span>
      {provider ? (
        <ProviderInstanceIcon
          driverKind={provider.driverKind}
          displayName={provider.displayName}
          accentColor={provider.accentColor}
          acpRegistryAgentId={provider.acpRegistryAgentId}
          acpRegistryIconUrl={provider.acpRegistryIconUrl}
          iconClassName="size-3.5 shrink-0"
        />
      ) : null}
      <SharedTooltipTrigger
        side="bottom"
        label={title}
        render={
          <span
            className="min-w-0 flex-1 truncate text-sm font-semibold"
            dir="auto"
            data-galaxy-pane-title=""
          />
        }
      >
        {title}
      </SharedTooltipTrigger>
      <GalaxyPaneTicket threadRef={threadRef} />
      <ChatStatus threadRef={threadRef} />
      <span className="flex shrink-0 items-center">
        <GalaxyPaneRelatives threadRef={threadRef} />
        {alone && !full ? null : (
          <PaneButton
            label={full ? gt`Show the other chats` : gt`Make full size`}
            onClick={toggleFull}
          >
            {full ? <Minimize2Icon className="size-3.5" /> : <Maximize2Icon className="size-3.5" />}
          </PaneButton>
        )}
        <GalaxyPaneMoveMenu
          threadRef={threadRef}
          windowId={windowId}
          onNewWindow={onNewWindow}
          onMove={onMove}
        />
        <PaneButton
          label={gt`Close chat`}
          onClick={() => actions.close(pane.id)}
          data-galaxy-pane-close=""
        >
          <XIcon className="size-3.5" />
        </PaneButton>
      </span>
    </div>
  );
}

/**
 * T3's chats side by side. The one in use is the main chat for the keyboard, and only it counts
 * as read. A chat that is alone or full size has T3's side panels too.
 */
export function GalaxyChatPanes({
  windowId,
  single,
  covered,
  actions,
  onNewWindow,
  onMove,
  onNeedsRoom,
}: {
  readonly windowId: GalaxyWindowId;
  /** Beside the board there is room for one chat, without side panels. */
  readonly single: boolean;
  readonly covered: boolean;
  readonly actions: GalaxyPaneActions;
  /** Moves a chat to a new Chat window. Left out where there can be none. */
  readonly onNewWindow?: ((paneId: string) => void) | undefined;
  readonly onMove: (paneId: string, to: GalaxyWindowId) => void;
  /** Something was opened that shows beside a full-size chat. */
  readonly onNeedsRoom: () => void;
}) {
  const gt = useGT();
  const host = useOwnerWindow();
  const state = useGalaxyPaneGroup(windowId, (group) => group);
  const inUse = useGalaxyPaneStore((store) => store.inUse === windowId);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState<{ readonly width: number; readonly height: number } | null>(
    null,
  );
  const [drag, setDrag] = useState<PaneDrag | null>(null);
  /** While a line between two chats is dragged. */
  const [dragShares, setDragShares] = useState<PaneShares | null>(null);

  const width = size?.width ?? 0;
  const height = size?.height ?? 0;
  const shown = size === null ? [] : visiblePanes(state, single ? 1 : paneCapacity(width, height));
  const columns = paneColumns(shown.length, width, height) ?? 1;
  const alone = shown.length === 1;
  const shape = shapeKey(shown.length, columns);
  const shares = dragShares ?? fitShares(state.shares[shape], shown.length, columns, width, height);
  const boxes = paneBoxes(shares);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures how many chats fit, which only the layout knows
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (grid === null) return;
    const measure = () =>
      setSize((previous) =>
        previous?.width === grid.clientWidth && previous.height === grid.clientHeight
          ? previous
          : { width: grid.clientWidth, height: grid.clientHeight },
      );
    measure();
    return observeResize(grid, measure);
  }, []);

  // Several windows show chats at once.
  const [shownBy] = useState(() => ({}));
  const shownKeys = shown.map(({ target }) => targetKey(target)).join("\n");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- notices and dialogs outside the workspace read which chats are on screen
  useLayoutEffect(() => {
    setShownPaneThreads(shownBy, shownKeys === "" ? [] : shownKeys.split("\n"));
  }, [shownBy, shownKeys]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the chats on screen when the workspace closes
  useEffect(() => () => setShownPaneThreads(shownBy, []), [shownBy]);

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    // The question box uses the same keys for its answers and has the first say.
    if (event.defaultPrevented || covered) return;
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const pane = state.panes[Number(/^Digit([1-6])$/.exec(event.code)?.[1]) - 1];
    if (pane === undefined) return;
    event.preventDefault();
    actions.activate(pane.id);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Alt and a number go to that chat from anywhere in this window
  useEffect(() => {
    host.addEventListener("keydown", onKeyDown);
    return () => host.removeEventListener("keydown", onKeyDown);
  }, [host]);

  const openDragged = (event: DragEvent, id: string | null, place: "here" | "beside") => {
    setDrag(null);
    const chat = draggedChat(event);
    if (chat === null) return;
    if (id !== null && place === "here") actions.openIn(chat, id);
    else actions.openBeside(chat, id);
  };
  const movePane = (event: DragEvent, id: string | null, move: "beside" | "swap") => {
    setDrag(null);
    draggedFrom = null;
    actions.move(event.dataTransfer.getData(PANE_DRAG_TYPE), move, id);
  };
  const isFull = state.panes.length >= GALAXY_PANE_LIMIT;

  return (
    <div
      ref={gridRef}
      data-galaxy-chat-panes=""
      className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-(--bg-well)"
      onDragEnter={(event) => {
        const kind = dragKindOf(event, windowId);
        if (kind !== null) setDrag(kind);
      }}
      onDragEnd={() => setDrag(null)}
      onDragLeave={(event) => {
        const next = event.relatedTarget;
        if (!(next instanceof Node && event.currentTarget.contains(next))) setDrag(null);
      }}
      onDrop={() => setDrag(null)}
    >
      {size !== null && shown.length === 0 ? (
        <div className="absolute inset-0 flex">
          <Empty className="flex-1">
            <EmptyHeader>
              <MessagesSquareIcon aria-hidden="true" className="size-6 text-(--ink-muted)" />
              <EmptyTitle>{gt`No chat open`}</EmptyTitle>
              <EmptyDescription>{gt`Pick one from the list, or start a new chat.`}</EmptyDescription>
            </EmptyHeader>
          </Empty>
          {drag === null ? null : (
            <DropZone
              label={drag === "chat" ? gt`Open here` : gt`Move here`}
              className="absolute inset-0"
              onDrop={(event) =>
                drag === "chat"
                  ? openDragged(event, null, "beside")
                  : movePane(event, null, "beside")
              }
            />
          )}
        </div>
      ) : null}
      <div className="absolute inset-0.5">
        {/* Moving a chat's elements would lose its scroll position, so only the drawn order changes. */}
        {shown
          .toSorted((a, b) => a.id.localeCompare(b.id))
          .map((pane) => {
            const index = shown.indexOf(pane);
            const active = inUse && pane.id === state.activeId;
            const box = boxes[index]!;
            const use = (event: SyntheticEvent) => {
              // Closing a chat is not using it, which would mark it as read.
              if (
                event.target instanceof Element &&
                event.target.closest("[data-galaxy-pane-close]")
              )
                return;
              actions.activate(pane.id);
            };
            return (
              <section
                key={pane.id}
                aria-label={gt`Chat ${{ number: state.panes.indexOf(pane) + 1 }}`}
                data-galaxy-pane={pane.id}
                // F6 goes from chat to chat, after the board and before anything to the right.
                data-workspace-group={1 + (index + 1) / 100}
                data-active={active ? "" : undefined}
                className={cn(
                  "absolute flex flex-col overflow-hidden border border-(--line-default) bg-background",
                  active && "border-(--th-accent) outline-1 outline-(--th-accent)",
                )}
                // The place in reading order, which the order of the elements does not tell.
                style={{
                  order: index,
                  left: `calc(${box.left * 100}% + 2px)`,
                  top: `calc(${box.top * 100}% + 2px)`,
                  width: `calc(${box.width * 100}% - 4px)`,
                  height: `calc(${box.height * 100}% - 4px)`,
                }}
                onPointerDownCapture={use}
                onFocusCapture={use}
              >
                <PaneBar
                  pane={pane}
                  number={state.panes.indexOf(pane) + 1}
                  active={active}
                  alone={alone}
                  full={alone && state.fullId === pane.id && state.panes.length > 1}
                  windowId={windowId}
                  actions={actions}
                  onNewWindow={onNewWindow && (() => onNewWindow(pane.id))}
                  onMove={(to) => onMove(pane.id, to)}
                />
                {/* oxlint-disable-next-line shadcn/no-unknown-classes -- .ge-pane-body selector is defined in ./galaxyTheme.css */}
                <div className="ge-pane-body flex min-h-0 min-w-0 flex-1">
                  <GalaxyPaneChat
                    target={pane.target}
                    background={covered}
                    pane={{
                      active,
                      full: alone && !single,
                      onGone: () => actions.close(pane.id),
                      onPromoted: (draftId, threadRef) =>
                        actions.promote(pane.id, draftId, threadRef),
                      onNeedsRoom: () => {
                        actions.setFull(pane.id);
                        onNeedsRoom();
                      },
                    }}
                  />
                </div>
                {drag === null ? null : (
                  <div className="absolute inset-0 z-50 flex flex-col">
                    {drag === "chat" ? (
                      <>
                        <div className="flex min-h-0 flex-2">
                          <DropZone
                            label={gt`Open here`}
                            className="flex-2"
                            onDrop={(event) => openDragged(event, pane.id, "here")}
                          />
                          <DropZone
                            label={gt`Open beside`}
                            className="flex-1"
                            onDrop={(event) => openDragged(event, pane.id, "beside")}
                          />
                        </div>
                        <DropZone
                          label={gt`Put in the message`}
                          className="min-h-0 flex-1"
                          onDrop={(event) => {
                            setDrag(null);
                            const chat = draggedChat(event);
                            if (chat?.kind !== "server") return;
                            const own = event.currentTarget.closest("[data-galaxy-pane]");
                            addThreadContextInside(own, chat.threadRef);
                          }}
                        />
                      </>
                    ) : (
                      <div className="flex min-h-0 flex-1">
                        <DropZone
                          label={gt`Swap`}
                          className="flex-2"
                          onDrop={(event) => movePane(event, pane.id, "swap")}
                        />
                        {drag === "moved" && !isFull ? (
                          <DropZone
                            label={gt`Move beside`}
                            className="flex-1"
                            onDrop={(event) => movePane(event, pane.id, "beside")}
                          />
                        ) : null}
                      </div>
                    )}
                  </div>
                )}
              </section>
            );
          })}
        {shown.length > 1 ? (
          <GalaxyPaneLines
            shares={shares}
            width={width}
            height={height}
            onMove={setDragShares}
            onDone={(next) => {
              setDragShares(null);
              if (next !== null) galaxyPanes.setShares(windowId, shape, next);
            }}
          />
        ) : null}
      </div>
    </div>
  );
}
