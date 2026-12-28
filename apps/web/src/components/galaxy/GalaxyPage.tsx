import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { GaugeIcon, MessagesSquareIcon, PlusIcon, RotateCwIcon, SettingsIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { startNewThreadFromContext } from "../../lib/chatThreadActions";
import { resolvePostMessageOrigin } from "../../lib/gamepadNav";
import { readNewThreadProjectRef } from "../../lib/newThreadProject";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { GALAXY_VIEW_NAME, useGalaxyBoardAddress } from "../../state/galaxy";
import type { ThreadRouteTarget } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { GalaxyBoardDictation } from "./GalaxyBoardDictation";
import { GalaxyChatDock } from "./GalaxyChatDock";
import { GalaxyFpsCounter } from "./GalaxyFpsCounter";
import { GalaxyLayoutRequests } from "./GalaxyLayoutRequests";
import { GalaxyNeedsYou, NeedsYouButton, openNeedsYou } from "./GalaxyNeedsYou";
import { receiveNeedsYouBoardMessage } from "./galaxyNeedsYouBoard";
import {
  GalaxyWindow,
  GalaxyWindowBar,
  type GalaxyWindowView,
  useGalaxyWindows,
} from "./GalaxyWindows";
import {
  applyGalaxyShellOpenMessage,
  isTrustedGalaxyFrameEvent,
  parseGalaxyBoardStatusMessage,
  parseGalaxyShellOpenMessage,
  parseGalaxyTicketNames,
  type GalaxyShellOpenMessage,
} from "./galaxyShell";
import { moveOldUnsentText } from "./galaxyOldChat";
import { galaxyPanes, useGalaxyPaneStore } from "./galaxyPaneStore";
import type { GalaxyWindowId } from "./galaxyPaneWindows";
import { useSmallWindows } from "./galaxySmallWindows";
import { askForSignIns } from "./providerSignIns";
import { setTicketNames, useGalaxyTicketLinks, useTicketsOpenOnBoard } from "./galaxyTicketLinks";
import { useGalaxyViewState } from "./galaxyViewState";
import { GALAXY_HOME_PATH } from "../sidebar/mainAppLocation";
import { useGalaxyPaneRoute } from "./useGalaxyPaneRoute";

/** The board starts with its whole width below this; the chat opens on request. */
const COLLAPSE_CHAT_BELOW_PX = 1440;
/** Below this the board is too narrow beside a chat, which covers it instead. */
const OVERLAY_CHAT_BELOW_PX = 1100;

function BoardUnavailableState({
  origin,
  onRetry,
  onOpenSettings,
}: {
  readonly origin: string | null;
  readonly onRetry: () => void;
  readonly onOpenSettings: () => void;
}) {
  const gt = useGT();
  return (
    <Empty className="size-full" data-galaxy-board-unreachable="">
      <EmptyHeader className="max-w-md">
        <EmptyTitle>{gt`Could not reach the board`}</EmptyTitle>
        <EmptyDescription>
          {origin
            ? gt`The Swarm Galaxy board at ${{ origin }} is not responding. Start the board server or set SWARM_GALAXY_BOARD_URL, then retry.`
            : gt`The Swarm Galaxy board server is not responding. Start the board server or set SWARM_GALAXY_BOARD_URL, then retry.`}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button size="sm" variant="default" onClick={onRetry}>
            <RotateCwIcon />
            {gt`Retry`}
          </Button>
          <Button size="sm" variant="outline" onClick={onOpenSettings}>
            <SettingsIcon />
            {gt`Settings`}
          </Button>
        </div>
      </EmptyContent>
    </Empty>
  );
}

function postThemeRequestToFrame(iframe: HTMLIFrameElement | null): void {
  if (!iframe?.contentWindow) return;
  try {
    const targetOrigin = resolvePostMessageOrigin(iframe.src, window.location.href);
    iframe.contentWindow.postMessage({ type: "sg-theme-request" }, targetOrigin);
  } catch {
    // Ignore postMessage failures while the frame is unloading or cross-origin restricted.
  }
}

function postShellVisibilityToFrame(iframe: HTMLIFrameElement | null, hidden: boolean): void {
  if (!iframe?.contentWindow) return;
  try {
    const targetOrigin = resolvePostMessageOrigin(iframe.src, window.location.href);
    if (targetOrigin === "*") return;
    iframe.contentWindow.postMessage({ type: "sg-shell-visibility", hidden }, targetOrigin);
  } catch {
    // Ignore postMessage failures while the frame is unloading or cross-origin restricted.
  }
}

function announceShellSupport(frame: HTMLIFrameElement | null) {
  if (!frame?.contentWindow) return;
  const origin = resolvePostMessageOrigin(frame.src, window.location.href);
  if (origin === "*") return;
  frame.contentWindow.postMessage({ type: "sg-shell-new-chat-ready" }, origin);
  frame.contentWindow.postMessage({ type: "sg-shell-usage-ready" }, origin);
}

function BoardFrame({
  workspace,
  environmentId,
  chatOpen,
  paused,
  onRetry,
  onOpenSettings,
  onShellOpen,
  onTicketNames,
  onShowBoard,
}: {
  readonly environmentId: EnvironmentId;
  readonly workspace?: "galaxy" | "backlog" | undefined;
  readonly chatOpen: boolean;
  readonly paused: boolean;
  readonly onRetry: () => void;
  readonly onOpenSettings: () => void;
  readonly onShellOpen: (message: GalaxyShellOpenMessage) => void;
  readonly onTicketNames: (names: ReadonlyMap<string, string>) => void;
  /** Brings this board into view for a ticket. Left out for a board that opens none. */
  readonly onShowBoard?: () => void;
}) {
  const gt = useGT();
  const address = useGalaxyBoardAddress(environmentId);
  // The first address is kept: a later ticket for the same board would only reload it.
  const [source, setSource] = useState<string | null>(null);
  if (source === null && address.status === "ready") {
    if (window.desktopBridge?.onGalaxyDisplays) {
      const url = new URL(address.url, window.location.href);
      url.searchParams.set("sgView", workspace ?? "single");
      setSource(url.href);
    } else {
      setSource(address.url);
    }
  }
  const host = useOwnerWindow();

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [unreachable, setUnreachable] = useState<{
    readonly active: boolean;
    readonly origin: string | null;
  }>({ active: false, origin: null });

  const handleShellOpen = useEffectEvent(onShellOpen);
  const handleTicketNames = useEffectEvent(onTicketNames);
  useTicketsOpenOnBoard({ frameRef: iframeRef, showBoard: onShowBoard });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window postMessage bridge for trusted Galaxy board shell actions and unreachable status; sg-theme-changed passes through to useGalaxyTheme
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = iframeRef.current;
      if (!isTrustedGalaxyFrameEvent(event, frame, window.location.href)) return;
      if (receiveNeedsYouBoardMessage(event.data, frame, () => openNeedsYou(), askForSignIns))
        return;
      if (
        event.data?.type === "sg-shell-new-chat-support" ||
        event.data?.type === "sg-shell-usage-support"
      ) {
        announceShellSupport(frame);
        return;
      }
      const shellMessage = parseGalaxyShellOpenMessage(event.data);
      if (shellMessage !== null) {
        handleShellOpen(shellMessage);
        return;
      }
      const ticketNames = parseGalaxyTicketNames(event.data);
      if (ticketNames !== null) {
        handleTicketNames(ticketNames);
        return;
      }
      const statusMessage = parseGalaxyBoardStatusMessage(event.data);
      if (statusMessage !== null && statusMessage.status === "unreachable") {
        setUnreachable({ active: true, origin: statusMessage.origin ?? null });
      }
    };
    host.addEventListener("message", onMessage);
    return () => host.removeEventListener("message", onMessage);
  }, [host]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- requests the active board theme from the iframe when the chat dock opens so theme vars stay in sync
  useEffect(() => {
    if (!chatOpen) return;
    postThemeRequestToFrame(iframeRef.current);
  }, [chatOpen]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- informs the board iframe when a shell modal pauses or resumes it so idle render/poll loops can sleep
  useEffect(() => {
    postShellVisibilityToFrame(iframeRef.current, paused);
  }, [paused]);

  if (unreachable.active || address.status === "failed") {
    return (
      <BoardUnavailableState
        origin={unreachable.origin}
        onRetry={onRetry}
        onOpenSettings={onOpenSettings}
      />
    );
  }

  if (source !== null) {
    const frame = (
      <iframe
        ref={iframeRef}
        src={source}
        title={workspace === "backlog" ? gt`Backlog` : GALAXY_VIEW_NAME}
        data-galaxy-board-frame=""
        className="size-full border-0"
        allow="clipboard-write; fullscreen; microphone; autoplay"
        onLoad={() => {
          postThemeRequestToFrame(iframeRef.current);
          announceShellSupport(iframeRef.current);
          if (paused) {
            postShellVisibilityToFrame(iframeRef.current, true);
          }
          try {
            const docEl = iframeRef.current?.contentDocument?.documentElement;
            if (docEl?.dataset.galaxyBoardStatus === "unreachable") {
              setUnreachable({
                active: true,
                origin: docEl.dataset.galaxyBoardOrigin ?? null,
              });
            }
          } catch {
            // Cross-origin frame; unreachable fallback still reports via postMessage.
          }
        }}
        onError={() => {
          setUnreachable({ active: true, origin: null });
        }}
        // The board is trusted like the app and needs its own origin; the sandbox only stops
        // one of its links from navigating the whole app away.
        // oxlint-disable-next-line react/iframe-missing-sandbox -- see above
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals"
      />
    );
    return (
      <>
        <GalaxyBoardDictation environmentId={environmentId} frameRef={iframeRef} host={host} />
        {frame}
        <GalaxyFpsCounter paused={paused} />
      </>
    );
  }

  return (
    <div className="flex size-full items-center justify-center">
      <Spinner />
    </div>
  );
}

/** The board, and the chats beside it, over it or in a window of their own. */
export function GalaxyPage({
  target = null,
  paused = false,
}: {
  /** The chat the page address names. */
  readonly target?: ThreadRouteTarget | null;
  readonly paused?: boolean;
}) {
  const gt = useGT();
  const newThread = useHandleNewThread();
  const navigate = useNavigate();
  const [view, updateView] = useGalaxyViewState();
  const { environments } = useEnvironments();
  const connectedIds = useConnectedEnvironmentIds();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connected = environments.filter((environment) =>
    connectedIds.includes(environment.environmentId),
  );
  // The board runs on one computer. Only servers that can serve theirs are offered; a stock T3
  // server would answer the frame with the app itself.
  const withBoard = connected.filter(
    (entry) => entry.serverConfig?.environment.capabilities.galaxyBoard === true,
  );
  const environment =
    withBoard.find((entry) => entry.environmentId === view.environmentId) ??
    withBoard.find((entry) => entry.environmentId === primaryEnvironmentId) ??
    withBoard[0] ??
    null;
  const stillLoading = connected.some((entry) => entry.serverConfig === null);
  const collapsed = useMediaQuery({ max: COLLAPSE_CHAT_BELOW_PX });
  const overlay = useMediaQuery({ max: OVERLAY_CHAT_BELOW_PX });
  const dockOpen = view.chatOpen ?? !collapsed;
  const displays = useGalaxyWindows({
    enabled: environment !== null,
    chatWindow: view.chatWindow,
    onChatWindow: (chatWindow) => updateView({ chatWindow }),
    onChatDocked: () => updateView({ chatOpen: true }),
    onChatsBack: (chatsShown) => {
      // The address can still name a chat that just went back among the hidden ones.
      if (!chatsShown && !dockOpen) void navigate({ to: GALAXY_HOME_PATH, replace: true });
    },
  });
  useSmallWindows(displays.ready && displays.hasWindows);
  const chatWindows = useGalaxyPaneStore((state) => state.windows);
  const chatOpen = Boolean(displays.chat) || dockOpen;
  const chatMode = displays.chat
    ? "window"
    : overlay || view.chatCovers === true
      ? "cover"
      : "beside";
  const chats = useGalaxyPaneRoute({
    target,
    paused,
    chatOpen: chatOpen && (displays.ready || target !== null),
    setChatOpen: (open) => updateView({ chatOpen: open }),
    // Beside the board one chat fits, so the next one takes its place.
    linkPlace: chatMode === "beside" ? "here" : "beside",
    reveal: displays.revealChats,
    onSeveral: () => {
      if (chatMode === "beside") updateView({ chatCovers: true });
    },
  });
  const selectView = (next: GalaxyWindowView) => {
    void displays.select(next, () => chats.show());
  };
  const [reloads, setReloads] = useState(0);
  const ticketNames = useGalaxyTicketLinks((state) => state.names);
  const openNewChat = (windowId?: GalaxyWindowId) => {
    if (windowId !== undefined) galaxyPanes.use(windowId);
    const inUse = useGalaxyPaneStore.getState().inUse;
    displays.raise(inUse === null ? "chat" : `chat:${inUse}`);
    void startNewThreadFromContext({
      activeDraftThread: newThread.activeDraftThread,
      activeThread: newThread.activeThread ?? undefined,
      defaultProjectRef: newThread.defaultProjectRef,
      handleNewThread: (ref) => newThread.handleNewThread(readNewThreadProjectRef(ref)),
    }).then((started) => {
      if (!started) openCommandPalette({ open: "new-thread-in" });
    });
  };
  const reload = () => {
    if (environment === null) return;
    setReloads((count) => count + 1);
  };
  const openSettings = () => {
    if (displays.multiple) void window.desktopBridge?.revealWindow();
    void navigate({ to: "/settings" });
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves text saved by the chat this one replaced, once
  useEffect(moveOldUnsentText, []);
  const openUsage = () => {
    if (displays.multiple || displays.chat) void window.desktopBridge?.revealWindow();
    void navigate({ to: "/usage" });
  };
  const setChatOpen = (open: boolean) => {
    if (open) {
      chats.show();
      return;
    }
    displays.dockChat();
    chats.hide();
  };
  const toggleChat = () => {
    setChatOpen(displays.raise("chat") || !chatOpen);
  };
  const openThreadChat = (threadRef: ScopedThreadRef) => {
    const { inUse } = useGalaxyPaneStore.getState();
    chats
      .of(inUse)
      .open(
        { kind: "server", threadRef },
        inUse === null && chatMode === "beside" ? "here" : "beside",
      );
  };
  const handleShellOpen = (message: GalaxyShellOpenMessage) => {
    if (message.target === "chat" && message.open !== false && displays.raise("chat")) {
      setChatOpen(true);
      return;
    }
    applyGalaxyShellOpenMessage(message, {
      chatOpen,
      setChatOpen,
      openSettings,
      openUsage,
      openNewChat: () => openNewChat(),
      openThread: openThreadChat,
    });
  };

  const boardCovered = chatOpen && chatMode === "cover";
  const showBoard = () => {
    if (displays.multiple) void window.desktopBridge?.revealWindow();
    if (displays.chat) return;
    if (overlay) chats.hide();
    else if (boardCovered) updateView({ chatCovers: false });
  };
  const openChatWindow = displays.hasWindows
    ? (paneId?: string) => {
        galaxyPanes.addWindow(displays.oneMonitor, paneId);
        chats.goToActive();
      }
    : undefined;
  const moveChat = (paneId: string, to: GalaxyWindowId) =>
    chats.of(to).move(paneId, "beside", null);
  const chat = chatOpen ? (
    <GalaxyChatDock
      windowId={null}
      mode={chatMode}
      covered={paused}
      actions={chats.of(null)}
      onShow={() => chats.show()}
      onNewWindow={openChatWindow}
      onMove={moveChat}
      canStayBeside={!overlay}
      ticketNames={ticketNames}
      onNewChat={() => openNewChat(null)}
      onOpenUsage={openUsage}
      onModeChange={(mode) => updateView({ chatCovers: mode === "cover" })}
      onClose={() => setChatOpen(false)}
      onPopOut={
        displays.chat
          ? () => {
              displays.dockChat();
              chats.show();
              void window.desktopBridge?.revealWindow();
            }
          : displays.popOutChat && (() => void displays.popOutChat?.())
      }
    />
  ) : null;

  return (
    <SidebarInset
      {...workspaceAreaProps("galaxy", 1)}
      className="h-(--app-shell-height) min-h-0 w-full overflow-hidden overscroll-y-none"
    >
      <GalaxyLayoutRequests
        environmentId={environment?.environmentId ?? null}
        displays={displays}
        covers={chatMode !== "beside"}
        view={view}
        updateView={updateView}
        onArranged={() => chats.arrived()}
      />
      {displays.multiple ? <GalaxyWindowBar view="galaxy" select={selectView} /> : null}
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-background sm:flex-row">
        {/* Phone shell bar (<640px): the mobile SWARM CONTROL board has no Chat/Settings rail,
            so phones need direct toggles while desktop & Steam Deck stay headerless. */}
        <header
          data-galaxy-phone-bar=""
          className="flex shrink-0 items-center gap-1.5 border-b border-border bg-background px-3 py-1.5 sm:hidden"
          style={{ paddingTop: "calc(0.375rem + env(safe-area-inset-top))" }}
        >
          <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
            {GALAXY_VIEW_NAME}
          </span>
          {environment !== null && withBoard.length > 1 ? (
            <Select
              value={environment.environmentId}
              onValueChange={(value) => {
                if (value !== null) updateView({ environmentId: value });
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-auto min-w-0 max-w-36"
                aria-label={gt({ context: "a T3 Code server to pick" })`Environment`}
              >
                <SelectValue>{environment.label}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {withBoard.map((entry) => (
                  <SelectItem key={entry.environmentId} value={entry.environmentId}>
                    {entry.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={gt`Reload board`}
            disabled={environment === null}
            onClick={reload}
          >
            <RotateCwIcon />
          </Button>
          <NeedsYouButton />
          <Button
            size="sm"
            variant={chatOpen ? "secondary" : "outline"}
            aria-pressed={chatOpen}
            data-galaxy-shell-toggle="chat"
            onClick={toggleChat}
          >
            <MessagesSquareIcon />
            <span>{gt({ context: "button that shows or hides the chat sidebar" })`Chat`}</span>
          </Button>
          <Button
            size="icon-sm"
            variant="outline"
            aria-label={gt`New chat`}
            onClick={() => openNewChat()}
          >
            <PlusIcon />
          </Button>
          <Button
            size="icon-sm"
            variant="outline"
            aria-label={gt`Usage`}
            aria-haspopup="dialog"
            data-galaxy-shell-toggle="usage"
            onClick={openUsage}
          >
            <GaugeIcon />
          </Button>
          <Button
            size="icon-sm"
            variant="outline"
            aria-label={gt`Settings`}
            data-galaxy-shell-toggle="settings"
            onClick={openSettings}
          >
            <SettingsIcon />
          </Button>
        </header>
        {displays.chat ? (
          <GalaxyWindow
            pane={displays.chat}
            view="chat"
            select={selectView}
            onClose={() => displays.close("chat")}
          >
            {chat}
          </GalaxyWindow>
        ) : (
          chat
        )}
        {chatWindows.map(({ id }) => {
          const pane = displays.otherChat(id);
          return pane === undefined ? null : (
            <GalaxyWindow
              key={id}
              pane={pane}
              view={`chat:${id}`}
              select={selectView}
              onClose={() => displays.close(`chat:${id}`)}
            >
              <GalaxyChatDock
                windowId={id}
                mode="window"
                covered={paused}
                actions={chats.of(id)}
                onShow={() => chats.goToActive()}
                canStayBeside={false}
                ticketNames={ticketNames}
                onNewChat={() => openNewChat(id)}
                onOpenUsage={openUsage}
                onModeChange={() => undefined}
                onClose={() => displays.close(`chat:${id}`)}
                onPopOut={() => {
                  galaxyPanes.closeWindow(id);
                  chats.show();
                  if (!displays.raise("chat")) void window.desktopBridge?.revealWindow();
                }}
                onNewWindow={openChatWindow}
                onMove={moveChat}
              />
            </GalaxyWindow>
          );
        })}
        {displays.backlog && environment ? (
          <GalaxyWindow
            pane={displays.backlog}
            view="backlog"
            select={selectView}
            onClose={() => displays.close("backlog")}
          >
            <BoardFrame
              key={`backlog:${environment.environmentId}:${reloads}`}
              workspace="backlog"
              environmentId={environment.environmentId}
              chatOpen={false}
              paused={paused}
              onRetry={reload}
              onOpenSettings={openSettings}
              onShellOpen={handleShellOpen}
              onTicketNames={setTicketNames}
            />
          </GalaxyWindow>
        ) : null}
        <div className="relative min-h-0 min-w-0 flex-1" inert={boardCovered}>
          {environment !== null && withBoard.length > 1 ? (
            <div className="absolute top-2 right-2 z-10 hidden rounded-md bg-background/85 shadow-sm backdrop-blur-sm sm:block">
              <Select
                value={environment.environmentId}
                onValueChange={(value) => {
                  if (value !== null) updateView({ environmentId: value });
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-auto max-w-72"
                  aria-label={gt({ context: "a T3 Code server to pick" })`Environment`}
                >
                  <SelectValue>{environment.label}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {withBoard.map((entry) => (
                    <SelectItem key={entry.environmentId} value={entry.environmentId}>
                      {entry.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          ) : null}
          {environment === null || !displays.ready ? (
            stillLoading || (environment !== null && !displays.ready) ? (
              <div className="flex size-full items-center justify-center">
                <Spinner />
              </div>
            ) : (
              <Empty className="size-full">
                <EmptyHeader>
                  <EmptyTitle>
                    {connected.length === 0
                      ? gt`No environment connected`
                      : gt`No connected environment has a Swarm Galaxy board`}
                  </EmptyTitle>
                </EmptyHeader>
                <EmptyContent>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <Button size="sm" variant="default" onClick={() => window.location.reload()}>
                      <RotateCwIcon />
                      {gt`Retry`}
                    </Button>
                    <Button size="sm" variant="outline" onClick={openSettings}>
                      <SettingsIcon />
                      {gt`Settings`}
                    </Button>
                  </div>
                </EmptyContent>
              </Empty>
            )
          ) : (
            <BoardFrame
              key={`${environment.environmentId}:${reloads}`}
              workspace={displays.multiple ? "galaxy" : undefined}
              environmentId={environment.environmentId}
              chatOpen={chatOpen}
              // The board stops drawing while nobody can see it.
              paused={paused || boardCovered}
              onRetry={reload}
              onOpenSettings={openSettings}
              onShellOpen={handleShellOpen}
              onTicketNames={setTicketNames}
              onShowBoard={showBoard}
            />
          )}
        </div>
        {/* On the side the chats leave free. */}
        <GalaxyNeedsYou
          side={chatOpen && !displays.chat ? "right" : "left"}
          onOpenChat={openThreadChat}
        />
      </div>
    </SidebarInset>
  );
}
