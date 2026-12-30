import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  MonitorIcon,
  MinusIcon,
  GaugeIcon,
  MessagesSquareIcon,
  PlusIcon,
  RotateCwIcon,
  SettingsIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { startNewThreadFromContext } from "../../lib/chatThreadActions";
import { resolvePostMessageOrigin } from "../../lib/gamepadNav";
import { readNewThreadProjectRef } from "../../lib/newThreadProject";
import {
  setSmallScreenPanelOpenForWindow,
  SMALL_SCREEN_MEDIA_QUERY,
} from "../../lib/smallScreenPanels";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useConnectedEnvironmentIds, useEnvironments } from "../../state/environments";
import { GALAXY_VIEW_NAME, useGalaxyBoardAddress } from "../../state/galaxy";
import type { ThreadRouteTarget } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { SidebarInset } from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { GALAXY_HOME_PATH } from "../sidebar/mainAppLocation";
import { GalaxyAccountBadge } from "./GalaxyAccount";
import { LinkedBoard } from "./boardLink/LinkedBoard";
import { GalaxyBoardDictation } from "./GalaxyBoardDictation";
import { type BrowserProject, GalaxyChatDock } from "./GalaxyChatDock";
import { GalaxyFpsCounter } from "./GalaxyFpsCounter";
import { GalaxyLayoutRequests } from "./GalaxyLayoutRequests";
import { boardFillsScreen, leaveBoardFullScreen } from "./galaxyFullScreen";
import { GalaxyNeedsYou, openNeedsYou } from "./GalaxyNeedsYou";
import { GalaxyProvidersBadge } from "./GalaxyProviders";
import { GalaxyWindow, type GalaxyWindowView, useGalaxyWindows } from "./GalaxyWindows";
import { useBoardEnvironment } from "./galaxyBoardEnvironment";
import { receiveNeedsYouBoardMessage } from "./galaxyNeedsYouBoard";
import { moveOldUnsentText } from "./galaxyOldChat";
import { galaxyPanes, useGalaxyPaneStore } from "./galaxyPaneStore";
import { useComposerDraftStore } from "../../composerDraftStore";
import { createGalaxyBrowserLinks, GalaxyBrowserLinks } from "./galaxyBrowserLinks";
import { everyPane, windowOfPane, groupOf, type GalaxyWindowId } from "./galaxyPaneWindows";
import {
  isScreenChatId,
  resolveActiveScreens,
  switchScreenKind,
  type GalaxyScreenId,
  type GalaxyScreenKind,
  type ResolvedGalaxyScreen,
} from "./galaxyScreens";
import {
  applyGalaxyShellOpenMessage,
  isTrustedGalaxyFrameEvent,
  parseGalaxyBoardStatusMessage,
  parseGalaxyShellOpenMessage,
  parseGalaxyTicketNames,
  type GalaxyShellOpenMessage,
} from "./galaxyShell";
import { useSmallWindows } from "./galaxySmallWindows";
import {
  buildGalaxyThemeStyle,
  useGalaxyTheme,
  parseGalaxyThemeMessage,
  publishGalaxyTheme,
} from "./galaxyTheme";
import { setTicketNames, useGalaxyTicketLinks, useTicketsOpenOnBoard } from "./galaxyTicketLinks";
import { useGalaxyViewState } from "./galaxyViewState";
import { useGalaxyPaneRoute } from "./useGalaxyPaneRoute";

/** The board starts with its whole width below this; the chat opens on request. */
const COLLAPSE_CHAT_BELOW_PX = 1440;
/** Below this the board is too narrow beside a chat, which covers it instead. */
const OVERLAY_CHAT_BELOW_PX = 1100;

function BoardUnavailableState({
  origin,
  canSwitchToChat,
  onRetry,
  onOpenSettings,
  onSwitchToChat,
}: {
  readonly origin: string | null;
  readonly canSwitchToChat: boolean;
  readonly onRetry: () => void;
  readonly onOpenSettings: () => void;
  readonly onSwitchToChat: () => void;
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
          {canSwitchToChat ? (
            <Button size="sm" variant="outline" onClick={onSwitchToChat}>
              <MessagesSquareIcon />
              {gt`Switch to Chat`}
            </Button>
          ) : null}
        </div>
      </EmptyContent>
    </Empty>
  );
}

function postToFrame(
  iframe: HTMLIFrameElement | null,
  message: Readonly<Record<string, unknown>>,
): void {
  if (!iframe?.contentWindow) return;
  try {
    const targetOrigin = resolvePostMessageOrigin(iframe.src, window.location.href);
    if (targetOrigin === "*") {
      const fallback = window.location.origin;
      if (fallback && fallback !== "null") iframe.contentWindow.postMessage(message, fallback);
      return;
    }
    iframe.contentWindow.postMessage(message, targetOrigin);
  } catch {
    // Ignore postMessage failures while the frame is unloading or cross-origin restricted.
  }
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
  postToFrame(iframe, { type: "sg-shell-visibility", hidden });
}

function announceShellSupport(frame: HTMLIFrameElement | null) {
  postToFrame(frame, { type: "sg-shell-usage-ready" });
}

// Keep existing installations on their current board until the native preview is enabled.
const BoardFrame = import.meta.env.VITE_SWARM_NATIVE_BOARD === "1" ? LinkedBoard : EmbeddedBoard;

function EmbeddedBoard({
  screenId,
  screenCount,
  canSwitchToChat,
  fullscreen,
  environmentId,
  chatLayout,
  paused,
  onRetry,
  onOpenSettings,
  onShellOpen,
  onNeedsYou,
  onTicketNames,
  onSwitchToChat,
  onToggleFullscreen,
  onShowBoard,
}: {
  readonly screenId: GalaxyScreenId;
  readonly screenCount: number;
  readonly canSwitchToChat: boolean;
  readonly fullscreen: boolean;
  readonly environmentId: EnvironmentId;
  readonly chatLayout: string;
  readonly paused: boolean;
  readonly onRetry: () => void;
  readonly onOpenSettings: () => void;
  readonly onNeedsYou: () => void;
  readonly onShellOpen: (message: GalaxyShellOpenMessage) => void;
  readonly onTicketNames: (names: ReadonlyMap<string, string>) => void;
  readonly onSwitchToChat: () => void;
  readonly onToggleFullscreen: () => void;
  /** Brings this board into view for a ticket. Left out for a board that opens none. */
  readonly onShowBoard?: () => void;
}) {
  const address = useGalaxyBoardAddress(environmentId);
  // The first address is kept: a later ticket for the same board would only reload it.
  const [source, setSource] = useState<string | null>(null);
  if (source === null && address.status === "ready") {
    if (window.desktopBridge?.onGalaxyDisplays) {
      const url = new URL(address.url, window.location.href);
      url.searchParams.set("sgView", screenCount > 1 ? "galaxy" : "single");
      url.searchParams.set("sgWindow", screenId);
      url.searchParams.set("sgControl", "1");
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

  const handleNeedsYou = useEffectEvent(onNeedsYou);
  const handleShellOpen = useEffectEvent(onShellOpen);
  const handleTicketNames = useEffectEvent(onTicketNames);
  const handleSwitchToChat = useEffectEvent(onSwitchToChat);
  const handleToggleFullscreen = useEffectEvent(onToggleFullscreen);
  const postScreenState = useEffectEvent((frame: HTMLIFrameElement | null) => {
    postToFrame(frame, {
      type: "sg-screen-state",
      kind: "main",
      screenId,
      screenCount,
      canSwitchToChat,
      fullscreen,
      hostFullscreen: true,
    });
  });
  useTicketsOpenOnBoard({ frameRef: iframeRef, showBoard: onShowBoard });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window postMessage bridge for trusted Galaxy board shell actions and unreachable status; shares the validated board palette across screens
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = iframeRef.current;
      if (!isTrustedGalaxyFrameEvent(event, frame, window.location.href)) return;
      if (receiveNeedsYouBoardMessage(event.data, frame, handleNeedsYou)) return;
      if (event.data?.type === "sg-shell-usage-support") {
        announceShellSupport(frame);
        return;
      }
      if (event.data?.type === "sg-screen-ready") {
        postScreenState(frame);
        return;
      }
      if (event.data?.type === "sg-screen-switch" && event.data.kind === "chat") {
        handleSwitchToChat();
        return;
      }
      if (event.data?.type === "sg-screen-fullscreen") {
        handleToggleFullscreen();
        return;
      }
      const themeMessage = parseGalaxyThemeMessage(event.data);
      if (themeMessage !== null) {
        publishGalaxyTheme(themeMessage);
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs screen mode and fullscreen state with the board's own top bar
  useEffect(() => {
    postToFrame(iframeRef.current, {
      type: "sg-screen-state",
      kind: "main",
      screenId,
      screenCount,
      canSwitchToChat,
      fullscreen,
      hostFullscreen: true,
    });
  }, [screenId, screenCount, canSwitchToChat, fullscreen]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ask remaining boards for fresh colors when screens change between Main and Chat
  useEffect(() => {
    if (!chatLayout) return;
    postThemeRequestToFrame(iframeRef.current);
  }, [chatLayout]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- informs the board iframe when a shell modal pauses or resumes it so idle render/poll loops can sleep
  useEffect(() => {
    postShellVisibilityToFrame(iframeRef.current, paused);
  }, [paused]);

  if (unreachable.active || address.status === "failed") {
    return (
      <BoardUnavailableState
        origin={unreachable.origin}
        canSwitchToChat={canSwitchToChat}
        onRetry={onRetry}
        onOpenSettings={onOpenSettings}
        onSwitchToChat={onSwitchToChat}
      />
    );
  }

  if (source !== null) {
    const frame = (
      <iframe
        ref={iframeRef}
        src={source}
        title={GALAXY_VIEW_NAME}
        data-galaxy-board-frame=""
        data-galaxy-screen-id={screenId}
        className="size-full border-0"
        allow="clipboard-write; fullscreen; microphone; autoplay"
        onLoad={() => {
          postThemeRequestToFrame(iframeRef.current);
          announceShellSupport(iframeRef.current);
          postScreenState(iframeRef.current);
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

interface ChatWindowControls {
  readonly hosts: readonly GalaxyWindowView[];
  readonly open: () => void;
  readonly focus: (host: GalaxyWindowView) => void;
}

function ScreenControls({
  windows,
  displays,
  view,
}: {
  displays: ReturnType<typeof useGalaxyWindows>;
  view: GalaxyWindowView;
  windows: ChatWindowControls;
}) {
  const gt = useGT();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const theme = useGalaxyTheme();
  const controls = displays.screenControls;
  if (!displays.hasWindows) return null;
  const physical = view === "galaxy" || view === "chat" || view === "backlog";
  const monitor = controls && physical ? controls : null;
  const full = monitor && monitor.count >= monitor.monitors;
  const change = async (add: boolean) => {
    if (!controls || !physical) return;
    setBusy(true);
    try {
      setFailed(!(await (add ? controls.add() : controls.remove(view))));
    } catch {
      setFailed(true);
    }
    setBusy(false);
  };
  const button =
    "inline-flex h-6 w-8 cursor-pointer items-center justify-center rounded-sm border border-(--line-strong) text-(--th-accent) [-webkit-app-region:no-drag] hover:bg-(--accent-25) disabled:cursor-default focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40";
  return (
    <div
      data-screen-controls={view}
      style={{
        ...buildGalaxyThemeStyle(theme),
        backgroundColor: "var(--bg-deck)",
        color: "var(--ink-primary)",
      }}
      data-ge-theme={theme.id}
      className="ge-theme-root flex h-8 shrink-0 items-center justify-end gap-1 border-b border-(--line-strong) bg-(--bg-deck) px-2 text-xs text-(--ink-primary) [-webkit-app-region:drag]"
    >
      <div className="mr-auto flex min-w-0 items-center gap-1 overflow-x-auto whitespace-nowrap [-webkit-app-region:no-drag]">
        <button
          type="button"
          className={button + " w-auto! shrink-0 gap-1 px-2"}
          onClick={windows.open}
        >
          <PlusIcon className="size-3.5" aria-hidden="true" />
          {gt`New Chat window`}
        </button>
        <span role="status" className="px-1 text-(--ink-secondary) tabular-nums">
          {gt`Chat windows: ${{ count: windows.hosts.length }}`}
        </span>
        {windows.hosts.map((host, index) => (
          <button
            key={host}
            type="button"
            data-galaxy-chat-host={host}
            aria-pressed={view === host}
            className={
              button +
              " w-auto! shrink-0 px-2 aria-pressed:border-(--th-accent) aria-pressed:bg-(--accent-25) aria-pressed:font-bold"
            }
            onClick={() => windows.focus(host)}
          >
            {gt`Chat ${{ number: index + 1 }}`}
          </button>
        ))}
      </div>
      {monitor && (
        <>
          <span role="status" className="truncate text-(--ink-secondary)">
            {failed ? gt`Could not change screens` : full ? gt`No free monitor` : null}
          </span>
          <MonitorIcon className="ml-2 size-4" aria-hidden="true" />
          <span className="mx-1 tabular-nums">
            {monitor.count} / {monitor.monitors}
          </span>
          {monitor.count > 1 && (
            <SharedTooltipTrigger
              side="bottom"
              label={gt`Remove this screen`}
              render={
                <button
                  type="button"
                  className={button}
                  disabled={busy}
                  aria-label={gt`Remove this screen`}
                  onClick={() => void change(false)}
                >
                  <MinusIcon className="size-4" />
                </button>
              }
            />
          )}
          <SharedTooltipTrigger
            side="bottom"
            label={gt`Add screen`}
            render={
              <button
                type="button"
                className={button}
                disabled={busy || !!full}
                aria-label={gt`Add screen`}
                onClick={() => void change(true)}
              >
                <PlusIcon className="size-4" />
              </button>
            }
          />
        </>
      )}
    </div>
  );
}

/** The board and chats across one to three screens, each either Main or Chat. */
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
  const connected = environments.filter((environment) =>
    connectedIds.includes(environment.environmentId),
  );
  const { environment, missing } = useBoardEnvironment();
  const stillLoading =
    connected.some((entry) => entry.serverConfig === null) ||
    missing?.connection.phase === "connecting";
  const collapsed = useMediaQuery({ max: COLLAPSE_CHAT_BELOW_PX });
  const overlay = useMediaQuery({ max: OVERLAY_CHAT_BELOW_PX });
  const dockOpen = view.chatOpen ?? !collapsed;
  const displays = useGalaxyWindows({
    enabled: environment !== null,
    chatWindow: view.chatWindow,
    screens: view.screens,
    onChatWindow: (chatWindow) => updateView({ chatWindow }),
    onChatDocked: () => updateView({ chatOpen: true }),
    onChatsBack: (chatsShown) => {
      // The address can still name a chat that just went back among the hidden ones.
      if (!chatsShown && !dockOpen) void navigate({ to: GALAXY_HOME_PATH, replace: true });
    },
  });
  useSmallWindows(displays.ready && displays.hasWindows);

  const activeScreenIds: GalaxyScreenId[] = ["1"];
  if (displays.chat) activeScreenIds.push("2");
  if (displays.backlog) activeScreenIds.push("3");
  const resolvedScreens = resolveActiveScreens(activeScreenIds, view.screens);
  const screen1 = resolvedScreens.find((entry) => entry.id === "1")!;
  const screen2 = resolvedScreens.find((entry) => entry.id === "2");
  const screen3 = resolvedScreens.find((entry) => entry.id === "3");
  const screenCount = resolvedScreens.length;

  const chatScreens = resolvedScreens.filter((entry) => entry.kind === "chat");
  const primaryChatScreen = chatScreens.find((entry) => entry.chatId === null);
  const anyDedicatedChat = chatScreens.length > 0;
  const showDockedChatOnScreen1 = screen1.kind === "main" && !anyDedicatedChat && dockOpen;

  const chatWindows = useGalaxyPaneStore((state) => state.windows);
  const extraChatWindows = chatWindows.filter(({ id }) => !isScreenChatId(id));
  const chatLayout = [
    showDockedChatOnScreen1 ? "docked" : "",
    ...chatScreens.map((screen) => screen.id),
    ...extraChatWindows.filter((entry) => !entry.folded).map((entry) => `extra:${entry.id}`),
  ]
    .filter(Boolean)
    .join(",");
  const chatOpen = anyDedicatedChat || dockOpen;
  const chatMode = anyDedicatedChat
    ? "window"
    : overlay || view.chatCovers === true
      ? "cover"
      : "beside";

  const hostViewForChat = (windowId: GalaxyWindowId): GalaxyWindowView => {
    const match = chatScreens.find((entry) => entry.chatId === windowId);
    if (match) {
      if (match.id === "1") return "galaxy";
      if (match.id === "2") return "chat";
      return "backlog";
    }
    if (windowId !== null && !isScreenChatId(windowId)) return `chat:${windowId}`;
    return "galaxy";
  };

  const mainBoardFull = () => screen1.kind === "main" && displays.mainFullscreenNow();
  const uncoverMain = () => {
    if (boardFillsScreen()) leaveBoardFullScreen();
    else if (mainBoardFull()) void displays.toggleFullscreen("galaxy");
  };
  const handleNeedsYou = () => {
    if (openNeedsYou() === "here" && mainBoardFull()) void displays.toggleFullscreen("galaxy");
  };

  const focusHost = (host: GalaxyWindowView) => {
    if (host === "galaxy") void window.desktopBridge?.revealWindow();
    else displays.raise(host);
  };
  const revealChatGroup = (windowId: GalaxyWindowId, from?: GalaxyWindowId) => {
    const host = hostViewForChat(windowId);
    // An explicit switch knows both windows even while neither document reports focus.
    if (from !== undefined && hostViewForChat(from) !== host) focusHost(host);
    else displays.revealHost(host);
  };

  const chats = useGalaxyPaneRoute({
    target,
    paused,
    chatOpen: chatOpen && (displays.ready || target !== null),
    setChatOpen: (open) => updateView({ chatOpen: open }),
    // Beside the board one chat fits, so the next one takes its place.
    linkPlace: chatMode === "beside" ? "here" : "beside",
    reveal: revealChatGroup,
    onSeveral: () => {
      if (chatMode === "beside") updateView({ chatCovers: true });
    },
  });

  const [browserLinks] = useState(createGalaxyBrowserLinks);
  const [reloads, setReloads] = useState(0);
  const ticketNames = useGalaxyTicketLinks((state) => state.names);

  const handleSwitchScreen = (screenId: GalaxyScreenId, nextKind: GalaxyScreenKind) => {
    const paneState = useGalaxyPaneStore.getState();
    const result = switchScreenKind(activeScreenIds, view.screens, screenId, nextKind, (wid) => {
      if (groupOf(paneState, wid).panes.length > 0) return true;
      return wid !== null && paneState.panes.some((pane) => pane.home === wid);
    });
    if (result === null) return;
    if (result.foldChatId !== null) {
      galaxyPanes.foldWindows((entry) => entry.id === result.foldChatId);
    }
    if (result.unfoldChatId !== undefined && result.unfoldChatId !== null) {
      galaxyPanes.ensureScreenWindow(result.unfoldChatId);
    }
    if (result.activeChatId !== undefined) {
      galaxyPanes.use(result.activeChatId);
    }
    if (nextKind === "main" && chatScreens.length === 1) {
      // Leave the chat route without docking the last Chat over the first board.
      chats.hide();
    }
    updateView({ screens: result.screens });
  };

  const raiseAnyChatScreen = (): boolean => {
    const inUse = useGalaxyPaneStore.getState().inUse;
    const preferred =
      chatScreens.find((entry) => entry.chatId === inUse) ?? primaryChatScreen ?? chatScreens[0];
    if (!preferred) return false;
    if (preferred.id === "1") {
      void window.desktopBridge?.revealWindow();
      return true;
    }
    return displays.raise(preferred.id === "2" ? "chat" : "backlog");
  };

  const project = newThread.defaultProjectRef;
  const browserProject: BrowserProject | null =
    project && project.environmentId === environment?.environmentId
      ? {
          environmentId: project.environmentId,
          create: async (windowId) => {
            galaxyPanes.use(windowId);
            const opened = await newThread.handleNewThread(project, {
              environmentSelection: "manual",
            });
            return opened
              ? { environmentId: project.environmentId, threadId: opened.threadId }
              : null;
          },
        }
      : null;
  const openNewChat = (windowId?: GalaxyWindowId) => {
    if (windowId !== undefined) galaxyPanes.use(windowId);
    else if (chatScreens.length > 0) {
      const current = useGalaxyPaneStore.getState().inUse;
      const valid =
        chatScreens.some((entry) => entry.chatId === current) ||
        extraChatWindows.some((entry) => entry.id === current && !entry.folded);
      if (!valid) galaxyPanes.use(chatScreens[0]!.chatId);
    }
    const inUse = useGalaxyPaneStore.getState().inUse;
    const hostView = hostViewForChat(inUse);
    if (hostView === "galaxy") {
      uncoverMain();
      void window.desktopBridge?.revealWindow();
    } else displays.raise(hostView);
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
    uncoverMain();
    if (displays.multiple) void window.desktopBridge?.revealWindow();
    void navigate({ to: "/settings" });
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves text saved by the chat this one replaced, once
  useEffect(moveOldUnsentText, []);
  const openUsage = () => {
    uncoverMain();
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
    setChatOpen(raiseAnyChatScreen() || !chatOpen);
  };
  const openThreadChat = (threadRef: ScopedThreadRef) => {
    const current = useGalaxyPaneStore.getState().inUse;
    const targetGroup =
      chatScreens.some((entry) => entry.chatId === current) ||
      extraChatWindows.some((entry) => entry.id === current && !entry.folded)
        ? current
        : (chatScreens[0]?.chatId ?? null);
    if (hostViewForChat(targetGroup) === "galaxy") uncoverMain();
    chats
      .of(targetGroup)
      .open(
        { kind: "server", threadRef },
        targetGroup === null && chatMode === "beside" ? "here" : "beside",
      );
  };
  const handleShellOpen = (message: GalaxyShellOpenMessage) => {
    if (message.target === "chat" && message.open !== false && raiseAnyChatScreen()) {
      setChatOpen(true);
      return;
    }
    const covered = mainBoardFull() || boardFillsScreen();
    if (message.target === "chat" && message.open !== false && covered) uncoverMain();
    applyGalaxyShellOpenMessage(message, {
      chatOpen: chatOpen && !covered,
      setChatOpen,
      openSettings,
      openUsage,
      openThread: openThreadChat,
    });
  };

  const boardCovered = showDockedChatOnScreen1 && chatMode === "cover";
  const showBoard = () => {
    if (displays.multiple) void window.desktopBridge?.revealWindow();
    if (anyDedicatedChat) return;
    if (overlay) chats.hide();
    else if (boardCovered) updateView({ chatCovers: false });
  };
  const openChatWindow = displays.hasWindows
    ? (paneId?: string) => {
        galaxyPanes.addWindow(true, paneId);
        chats.arrived();
      }
    : undefined;
  const openGroups = [
    ...(showDockedChatOnScreen1 ? [null] : []),
    ...chatScreens.map((screen) => screen.chatId),
    ...extraChatWindows
      .filter(({ id, folded }) => !folded && displays.otherChat(id))
      .map(({ id }) => id),
  ];
  const windows: ChatWindowControls = {
    hosts: openGroups.map(hostViewForChat),
    open: () => openChatWindow?.(),
    focus: (host) => {
      const group = openGroups.find((id) => hostViewForChat(id) === host);
      if (group === undefined) return;
      galaxyPanes.use(group);
      chats.arrived();
      focusHost(host);
    },
  };
  const moveChat = (paneId: string, to: GalaxyWindowId) =>
    chats.of(to).move(paneId, "beside", null);

  const renderScreenChat = (
    screen: ResolvedGalaxyScreen,
    viewKey: "galaxy" | "chat" | "backlog",
  ) => (
    <GalaxyChatDock
      browserProject={browserProject}
      windowId={screen.chatId}
      mode="window"
      covered={paused}
      actions={chats.of(screen.chatId)}
      onShow={() => {
        galaxyPanes.use(screen.chatId);
        chats.goToActive();
      }}
      onNewWindow={openChatWindow}
      onMove={moveChat}
      canStayBeside={false}
      ticketNames={ticketNames}
      onNewChat={() => openNewChat(screen.chatId)}
      onOpenUsage={openUsage}
      onModeChange={() => undefined}
      onClose={() => {
        if (viewKey !== "galaxy") displays.close(viewKey);
      }}
      onPopOut={
        screen.id === "2" && screen.chatId === null && screenCount <= 2
          ? () => {
              displays.dockChat();
              chats.show();
              void window.desktopBridge?.revealWindow();
            }
          : undefined
      }
      screenSwitch={
        screenCount > 1 ? { onMain: () => handleSwitchScreen(screen.id, "main") } : undefined
      }
      fullscreen={displays.isFullscreen(viewKey)}
      onToggleFullscreen={() => void displays.toggleFullscreen(viewKey)}
      onCloseWindow={
        viewKey !== "galaxy" && window.desktopBridge?.closeMainWindow
          ? () => displays.close(viewKey)
          : undefined
      }
      needsYouPlace={
        screen.id === "1" ? "page" : screen.chatId === null ? "window" : `window:${screen.chatId}`
      }
    />
  );

  const dockedChat = showDockedChatOnScreen1 ? (
    <GalaxyChatDock
      browserProject={browserProject}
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
      onPopOut={displays.popOutChat && (() => void displays.popOutChat?.())}
      fullscreen={displays.isFullscreen("galaxy")}
      onToggleFullscreen={
        displays.hasWindows ? () => void displays.toggleFullscreen("galaxy") : undefined
      }
    />
  ) : null;

  const secondaryTitle = (screen: ResolvedGalaxyScreen) => {
    if (screen.kind === "main") return GALAXY_VIEW_NAME;
    const chatIndex = chatScreens.findIndex((entry) => entry.id === screen.id);
    return chatIndex <= 0 ? gt`Chat` : gt`Chat ${{ number: chatIndex + 1 }}`;
  };

  const renderSecondaryScreen = (
    screen: ResolvedGalaxyScreen | undefined,
    pane: ReturnType<typeof useGalaxyWindows>["chat"],
    viewKey: "chat" | "backlog",
  ) => {
    if (!screen || !pane) return null;
    if (screen.kind === "chat") {
      return (
        <GalaxyWindow pane={pane} title={secondaryTitle(screen)}>
          <ScreenControls windows={windows} displays={displays} view={viewKey} />
          <div className="relative min-h-0 flex-1">{renderScreenChat(screen, viewKey)}</div>
        </GalaxyWindow>
      );
    }
    if (!environment) return null;
    return (
      <GalaxyWindow pane={pane} title={GALAXY_VIEW_NAME}>
        <ScreenControls windows={windows} displays={displays} view={viewKey} />
        <div className="relative min-h-0 flex-1">
          <BoardFrame
            key={`screen-${screen.id}:${environment.environmentId}:${reloads}`}
            screenId={screen.id}
            screenCount={screenCount}
            canSwitchToChat={screen.canSwitchToChat}
            fullscreen={displays.isFullscreen(viewKey)}
            environmentId={environment.environmentId}
            chatLayout={chatLayout}
            paused={paused}
            onRetry={reload}
            onOpenSettings={openSettings}
            onNeedsYou={handleNeedsYou}
            onShellOpen={handleShellOpen}
            onTicketNames={setTicketNames}
            onSwitchToChat={() => handleSwitchScreen(screen.id, "chat")}
            onToggleFullscreen={() => void displays.toggleFullscreen(viewKey)}
          />
        </div>
      </GalaxyWindow>
    );
  };

  const revealBrowser = (ref: ScopedThreadRef) => {
    const state = useGalaxyPaneStore.getState();
    const pane = everyPane(state).find(({ target }) => {
      const owner =
        target.kind === "server"
          ? target.threadRef
          : useComposerDraftStore.getState().getDraftSession(target.draftId);
      return owner?.environmentId === ref.environmentId && owner.threadId === ref.threadId;
    });
    if (!pane) return false;
    const group = windowOfPane(state, pane.id);
    if (group === undefined || !openGroups.includes(group)) return false;
    const host = hostViewForChat(group);
    const view =
      host === "galaxy"
        ? window
        : host === "chat"
          ? displays.chat?.window
          : host === "backlog"
            ? displays.backlog?.window
            : displays.otherChat(host.slice("chat:".length))?.window;
    if (!view || view.closed) return false;
    if (view.matchMedia(SMALL_SCREEN_MEDIA_QUERY).matches) {
      setSmallScreenPanelOpenForWindow(view, "rightPanel", true);
    }
    galaxyPanes.activate(pane.id);
    windows.focus(host);
    return true;
  };

  const page = (
    <SidebarInset
      {...workspaceAreaProps("galaxy", 1)}
      className="h-(--app-shell-height) min-h-0 w-full overflow-hidden overscroll-y-none"
    >
      <ScreenControls windows={windows} displays={displays} view="galaxy" />
      <GalaxyLayoutRequests
        environmentId={environment?.environmentId ?? null}
        displays={displays}
        covers={chatMode !== "beside"}
        view={view}
        updateView={updateView}
        onArranged={() => chats.arrived()}
      />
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
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={gt`Reload board`}
            disabled={environment === null}
            onClick={reload}
          >
            <RotateCwIcon />
          </Button>
          <GalaxyAccountBadge />
          <GalaxyProvidersBadge />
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
        {dockedChat}
        {renderSecondaryScreen(screen2, displays.chat, "chat")}
        {renderSecondaryScreen(screen3, displays.backlog, "backlog")}
        {extraChatWindows.map(({ id }) => {
          const pane = displays.otherChat(id);
          const viewKey: `chat:${string}` = `chat:${id}`;
          return pane === undefined ? null : (
            <GalaxyWindow
              key={id}
              pane={pane}
              title={gt`Chat ${{ number: windows.hosts.indexOf(viewKey) + 1 }}`}
            >
              <ScreenControls windows={windows} displays={displays} view={viewKey} />
              <div className="relative min-h-0 flex-1">
                <GalaxyChatDock
                  browserProject={browserProject}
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
                  onClose={() => displays.close(viewKey)}
                  onPopOut={() => {
                    galaxyPanes.closeWindow(id);
                    chats.show();
                    if (!raiseAnyChatScreen()) void window.desktopBridge?.revealWindow();
                  }}
                  onNewWindow={openChatWindow}
                  onMove={moveChat}
                  fullscreen={displays.isFullscreen(viewKey)}
                  onToggleFullscreen={() => void displays.toggleFullscreen(viewKey)}
                  onCloseWindow={
                    window.desktopBridge?.closeMainWindow
                      ? () => displays.close(viewKey)
                      : undefined
                  }
                />
              </div>
            </GalaxyWindow>
          );
        })}
        {screen1.kind === "chat" ? (
          <div className="relative min-h-0 min-w-0 flex-1">
            {renderScreenChat(screen1, "galaxy")}
          </div>
        ) : (
          <div className="relative min-h-0 min-w-0 flex-1" inert={boardCovered}>
            {environment === null || !displays.ready ? (
              stillLoading || (environment !== null && !displays.ready) ? (
                <div className="flex size-full items-center justify-center">
                  <Spinner />
                </div>
              ) : (
                <Empty className="size-full">
                  <EmptyHeader>
                    <EmptyTitle>
                      {missing !== null
                        ? gt`${{ computer: missing.label }} solar system is offline`
                        : connected.length === 0
                          ? gt`No solar system connected`
                          : gt`No connected solar system has a Swarm Galaxy board`}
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
                key={`screen-1:${environment.environmentId}:${reloads}`}
                screenId="1"
                screenCount={screenCount}
                canSwitchToChat={screen1.canSwitchToChat}
                fullscreen={displays.isFullscreen("galaxy")}
                environmentId={environment.environmentId}
                chatLayout={chatLayout}
                // The board stops drawing while nobody can see it.
                paused={paused || boardCovered}
                onRetry={reload}
                onOpenSettings={openSettings}
                onNeedsYou={handleNeedsYou}
                onShellOpen={handleShellOpen}
                onTicketNames={setTicketNames}
                onSwitchToChat={() => handleSwitchScreen("1", "chat")}
                onToggleFullscreen={() => void displays.toggleFullscreen("galaxy")}
                onShowBoard={showBoard}
              />
            )}
          </div>
        )}
        {/* On the side the chats leave free. */}
        {screen1.kind === "main" ? (
          <GalaxyNeedsYou
            side={showDockedChatOnScreen1 ? "right" : "left"}
            onOpenChat={openThreadChat}
          />
        ) : null}
      </div>
    </SidebarInset>
  );
  return (
    <GalaxyBrowserLinks
      value={{
        copy: browserLinks.copy,
        focus: (href, id) => browserLinks.focus(href, id, revealBrowser),
      }}
    >
      {page}
    </GalaxyBrowserLinks>
  );
}
