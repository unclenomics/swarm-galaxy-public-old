import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { usePreviewAvailable } from "~/browser/previewRuntime";
import { canOpenLinksInApp } from "~/browser/browserLinkTarget";
import { previewEnvironment } from "~/state/preview";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { dispatchPreviewAction } from "../preview/previewActionBus";
import { addBrowserSurface } from "../preview/addBrowserSurface";
import { toastManager } from "../ui/toast";
import { useAtomValue } from "@effect/atom-react";
import { filterSearchableThreads } from "@t3tools/client-runtime/state/thread-search";
import { sortThreads } from "@t3tools/client-runtime/state/thread-sort";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import {
  ArrowLeftToLineIcon,
  ExternalLinkIcon,
  GaugeIcon,
  GlobeIcon,
  ListIcon,
  Maximize2Icon,
  MaximizeIcon,
  MinimizeIcon,
  MonitorIcon,
  PanelLeftIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";

import { openCommandPalette } from "../../commandPaletteBus";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useResizeDrag } from "../../hooks/useResizeDrag";
import { useViewportSize } from "../../hooks/useViewportSize";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { isElectron } from "../../env";
import { useClientSettings } from "../../hooks/useSettings";
import { shortcutLabelForCommand } from "../../keybindings";
import {
  setSmallScreenPanelOpenForWindow,
  SMALL_SCREEN_MEDIA_QUERY,
} from "../../lib/smallScreenPanels";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { cn, isMacPlatform } from "../../lib/utils";
import { useVisibleThreadShells } from "../../state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { shownPaneThreads, subscribeShownPaneThreads } from "../../shownPaneThreads";
import { popOutThread } from "../../threadPopoutActions";
import type { ThreadRouteTarget } from "../../threadRoutes";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { PortalContainerContext, usePortalContainer } from "../ui/portal-container";
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { GalaxyAccountBadge } from "./GalaxyAccount";
import { ChatSlots } from "./ChatSlotButtons";
import { GalaxyChatPanes } from "./GalaxyChatPanes";
import { GalaxyLayoutMenu } from "./GalaxyLayoutMenu";
import { GalaxyNeedsYou } from "./GalaxyNeedsYou";
import { GalaxyPairButton } from "./GalaxyPairing";
import { GalaxyProvidersBadge } from "./GalaxyProviders";
import { GalaxyReadAloud } from "./GalaxyReadAloud";
import {
  deriveThreadStatusKind,
  galaxyThreadKeyOf,
  type GalaxyOpenPlace,
  GalaxyThreadList,
} from "./GalaxyThreadList";
import {
  GALAXY_PANE_LAYOUTS,
  type GalaxyPane,
  type GalaxyPaneLayout,
  targetKey,
} from "./galaxyPaneGroup";
import { galaxyPanes, useGalaxyPaneGroup } from "./galaxyPaneStore";
import type { GalaxyWindowId } from "./galaxyPaneWindows";
import { buildGalaxyThemeStyle, useGalaxyTheme } from "./galaxyTheme";
import "./galaxyTheme.css";
import type { GalaxyPaneActions } from "./useGalaxyPaneRoute";

const WIDTH_STORAGE_KEY = "swarm-galaxy:chat-width:v1";
const LIST_FOLDED_KEY = "swarm-galaxy:chat-list-folded:v1";
const LIST_SPLIT_KEY = "swarm-galaxy:chat-list-split:v1";

const DEFAULT_WIDTH_PX = 440;
const MIN_WIDTH_PX = 360;
/** The list's share of the stacked body when nothing is stored. */
const DEFAULT_LIST_SPLIT = 0.4;
/** How far an arrow key moves the split. */
const SPLIT_KEY_STEP = 0.02;
/** Board width a chat beside it leaves. */
const MIN_BOARD_WIDTH_PX = 680;
/** Wide enough for the list and one readable chat. */
const LIST_BESIDE_CHATS = "(min-width: 48rem)";

/**
 * `beside`: one chat next to the board. `cover`: over the board. `window`: in a window of its own.
 */
export type GalaxyChatMode = "beside" | "cover" | "window";

function BarButton({
  label,
  shortcut,
  active,
  onClick,
  children,
  className,
  ...props
}: {
  readonly label: string;
  readonly shortcut?: string | null;
  readonly active?: boolean;
  readonly "aria-disabled"?: boolean;
  readonly "aria-description"?: string | undefined;
  readonly onClick: () => void;
  readonly children: ReactNode;
  readonly className?: string;
  readonly [attribute: `data-${string}`]: string | undefined;
}) {
  return (
    <SharedTooltipTrigger
      side="bottom"
      label={shortcut ? `${label} (${shortcut})` : label}
      render={
        <button
          type="button"
          // oxlint-disable-next-line shadcn/no-unknown-classes -- .ge-dock-btn selector is defined in ./galaxyTheme.css
          className={cn("ge-dock-btn shrink-0", className)}
          aria-label={label}
          aria-pressed={active}
          onClick={onClick}
          {...props}
        >
          {children}
        </button>
      }
    />
  );
}

function LayoutPicker({
  layout,
  onPick,
}: {
  readonly layout: GalaxyPaneLayout | null;
  readonly onPick: (layout: GalaxyPaneLayout) => void;
}) {
  const gt = useGT();
  return (
    <div
      role="group"
      aria-label={gt`Chats on screen`}
      data-galaxy-pane-layouts=""
      className="flex shrink-0 items-center rounded-xs border border-(--line-default)"
    >
      {GALAXY_PANE_LAYOUTS.map((count) => {
        const columns = count <= 3 ? count : count / 2;
        return (
          <BarButton
            key={count}
            label={count === 1 ? gt`Show one chat` : gt`Show ${{ count }} chats`}
            active={layout === count}
            onClick={() => onPick(count)}
            className="gap-1.5 border-0"
          >
            <span
              aria-hidden="true"
              className="grid h-3 w-4 gap-px @max-4xl:hidden"
              style={{ gridTemplateColumns: `repeat(${columns}, 1fr)` }}
            >
              {Array.from({ length: count }, (_, index) => (
                <span key={index} className="bg-current opacity-70" />
              ))}
            </span>
            {count}
          </BarButton>
        );
      })}
    </div>
  );
}

function WaitingChats({
  panes,
  titleOf,
  onShow,
}: {
  readonly panes: ReadonlyArray<GalaxyPane>;
  readonly titleOf: (pane: GalaxyPane) => string;
  readonly onShow: (id: string) => void;
}) {
  const gt = useGT();
  const label = gt`${{ count: panes.length }} more open`;
  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            // oxlint-disable-next-line shadcn/no-unknown-classes -- .ge-dock-btn selector is defined in ./galaxyTheme.css
            className="ge-dock-btn shrink-0"
            aria-label={label}
            data-galaxy-waiting-chats=""
          />
        }
      >
        <span className="@max-5xl:hidden">{label}</span>
        <span className="tabular-nums @5xl:hidden">{`+${panes.length}`}</span>
      </MenuTrigger>
      <MenuPopup align="start">
        {panes.map((pane) => (
          <MenuItem key={pane.id} onClick={() => onShow(pane.id)}>
            <MenuItemLabel>{titleOf(pane)}</MenuItemLabel>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

function readStoredWidth(): number {
  try {
    const width = Number(localStorage.getItem(WIDTH_STORAGE_KEY));
    return Number.isFinite(width) && width > 0 ? width : DEFAULT_WIDTH_PX;
  } catch {
    return DEFAULT_WIDTH_PX;
  }
}

function readStoredSplit(): number {
  try {
    const stored = localStorage.getItem(LIST_SPLIT_KEY);
    if (stored === null) return DEFAULT_LIST_SPLIT;
    const split = Number(stored);
    return Number.isFinite(split) && split >= 0 && split <= 1 ? split : DEFAULT_LIST_SPLIT;
  } catch {
    return DEFAULT_LIST_SPLIT;
  }
}

const clampSplit = (split: number) => Math.max(0, Math.min(1, split));

export interface BrowserProject {
  readonly environmentId: EnvironmentId;
  readonly create: (windowId: GalaxyWindowId) => Promise<ScopedThreadRef | null>;
}

/** The chat list, and the chats that are open beside it. */
export function GalaxyChatDock({
  windowId,
  mode,
  covered,
  actions,
  onShow,
  canStayBeside,
  ticketNames,
  onNewChat,
  browserProject,
  onOpenUsage,
  onModeChange,
  onClose,
  onPopOut,
  onNewWindow,
  onMove,
  screenSwitch,
  fullscreen,
  onToggleFullscreen,
  onCloseWindow,
  needsYouPlace: needsYouPlaceOverride,
}: {
  readonly windowId: GalaxyWindowId;
  readonly mode: GalaxyChatMode;
  /** Settings or Usage is open over the chats. */
  readonly covered: boolean;
  readonly actions: GalaxyPaneActions;
  /** Goes to the chat in use here. */
  readonly onShow: () => void;
  /** The window has room for the board next to a chat. */
  readonly canStayBeside: boolean;
  readonly ticketNames: ReadonlyMap<string, string> | undefined;
  readonly onNewChat: () => void;
  readonly browserProject: BrowserProject | null;
  readonly onOpenUsage: () => void;
  readonly onModeChange: (mode: "beside" | "cover") => void;
  readonly onClose: () => void;
  /** Moves the chats to their own window, or back. */
  readonly onPopOut?: (() => void) | undefined;
  /** Opens another Chat window, with a chat if one is given. Left out where there can be none. */
  readonly onNewWindow?: ((paneId?: string) => void) | undefined;
  readonly onMove: (paneId: string, to: GalaxyWindowId) => void;
  /** Switches this screen between Main and Chat from its own top bar. */
  readonly screenSwitch?: { readonly onMain: () => void } | undefined;
  readonly fullscreen?: boolean | undefined;
  /** Toggles full screen on this screen only. */
  readonly onToggleFullscreen?: (() => void) | undefined;
  /** Closes this secondary window (Windows/Linux frameless windows). */
  readonly onCloseWindow?: (() => void) | undefined;
  readonly needsYouPlace?: "page" | "window" | `window:${string}` | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const theme = useGalaxyTheme();
  const themeStyle = buildGalaxyThemeStyle(theme);
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const sortOrder = useClientSettings((settings) => settings.sidebarThreadSortOrder);
  const threads = sortThreads(filterSearchableThreads(useVisibleThreadShells(true)), sortOrder);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const needsYouPlace =
    needsYouPlaceOverride ??
    (mode !== "window" ? "page" : windowId === null ? "window" : (`window:${windowId}` as const));
  const panes = useGalaxyPaneGroup(windowId, (group) => group.panes);
  const layout = useGalaxyPaneGroup(windowId, (group) => group.layout);
  const activeId = useGalaxyPaneGroup(windowId, (group) => group.activeId);

  const beside = mode === "beside";
  const listFits = useMediaQuery(LIST_BESIDE_CHATS) && !beside;
  // Null follows the room there is.
  const [listOpen, setListOpen] = useState<boolean | null>(null);
  const showList = listOpen ?? listFits;
  const [listFolded, setFolded] = useLocalStorage(LIST_FOLDED_KEY, false, Schema.Boolean);
  const folded = listFits && listFolded;
  const { width: viewport } = useViewportSize();
  const minList = 208;
  const maxList = Math.max(minList, Math.min(560, viewport - 488));
  const savedWidth = useGalaxyPaneGroup(windowId, (group) => group.listWidth);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const clampList = (value: number) => Math.max(minList, Math.min(maxList, value));
  const listWidth = clampList(dragWidth ?? savedWidth ?? 288);
  const keepWidth = (value: number) => galaxyPanes.setListWidth(windowId, clampList(value));
  const drag = useResizeDrag<HTMLDivElement>(() => ({
    width: listWidth,
    edge: "right",
    bounds: { min: minList, max: maxList },
    resize(next) {
      setDragWidth(next);
      return next;
    },
    finish(next, moved) {
      if (moved) keepWidth(next);
    },
    cleanup: () => setDragWidth(null),
  }));
  const listId = useId();
  const listToggleRef = useRef<HTMLButtonElement | null>(null);
  const asideRef = useRef<HTMLElement | null>(null);
  const host = useOwnerWindow();
  const popupHost = usePortalContainer() ?? host.document.body;
  const [popups, setPopups] = useState<HTMLElement | null>(null);

  const [width, setWidth] = useState(readStoredWidth);
  const resize = useRef<{ readonly startX: number; readonly startWidth: number } | null>(null);
  // Without room beside the chats the list stacks above them, split by a divider that goes end to end.
  const stacked = !listFits;
  const [split, setSplit] = useState(readStoredSplit);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const splitRef = useRef<HTMLDivElement | null>(null);
  const splitDrag = useRef<{
    readonly startY: number;
    readonly startSplit: number;
    readonly room: number;
  } | null>(null);
  const keepSplit = (next: number) => {
    const clamped = clampSplit(next);
    setSplit(clamped);
    try {
      localStorage.setItem(LIST_SPLIT_KEY, String(clamped));
    } catch {
      // Without storage the split lasts until the page closes.
    }
  };
  const shownKeys = useSyncExternalStore(subscribeShownPaneThreads, shownPaneThreads);

  const active = panes.find((pane) => pane.id === activeId) ?? null;
  const activeRef = active?.target.kind === "server" ? active.target.threadRef : null;
  const activeKey = active === null ? null : targetKey(active.target);
  const draft = useComposerDraftStore((store) =>
    active?.target.kind === "draft" ? (store.getDraftSession(active.target.draftId) ?? null) : null,
  );
  const environmentId =
    activeRef?.environmentId ??
    draft?.environmentId ??
    primaryEnvironmentId ??
    environments[0]?.environmentId ??
    null;

  const browserRef =
    activeRef ?? (draft ? scopeThreadRef(draft.environmentId, draft.threadId) : null);
  const browserEnvironment = active
    ? (browserRef?.environmentId ?? null)
    : (browserProject?.environmentId ?? null);
  const available = usePreviewAvailable(browserEnvironment);
  const allowed = useEnvironmentScope(browserEnvironment, AuthPreviewOperateScope);
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const [opening, setOpening] = useState(false);
  const disabled = opening || !browserEnvironment || !available || !allowed;
  const openBrowser = async () => {
    if (disabled) return;
    setOpening(true);
    try {
      if (active) actions.activate(active.id);
      const threadRef = active ? browserRef : await browserProject?.create(windowId);
      if (!threadRef || !canOpenLinksInApp(threadRef)) throw new Error();
      if (host.matchMedia(SMALL_SCREEN_MEDIA_QUERY).matches) {
        setSmallScreenPanelOpenForWindow(host, "rightPanel", true);
      }
      const result = await addBrowserSurface({ threadRef, openPreview });
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return;
        throw new Error();
      }
      host.requestAnimationFrame(() => {
        if (host.document.activeElement?.hasAttribute("data-galaxy-header-new-browser")) {
          dispatchPreviewAction("focus-url", host);
        }
      });
    } catch {
      toastManager.add({ type: "error", title: gt`Unable to open browser` });
    } finally {
      setOpening(false);
    }
  };

  const titleByKey = new Map(threads.map((thread) => [galaxyThreadKeyOf(thread), thread.title]));
  const working = threads.filter((thread) => deriveThreadStatusKind(thread) === "running").length;
  const visible = panes.filter((pane) => shownKeys.has(targetKey(pane.target)));
  const waiting = panes.filter(
    (pane) => pane.id !== activeId && !shownKeys.has(targetKey(pane.target)),
  );
  const titleOf = (pane: GalaxyPane) =>
    pane.target.kind === "draft"
      ? gt`New chat`
      : titleByKey.get(targetKey(pane.target))?.trim() || gt`Untitled chat`;

  const openChat = (chat: ThreadRouteTarget, place: GalaxyOpenPlace) => {
    if (place === "window") {
      if (chat.kind === "server") popOutThread(chat.threadRef, m);
      return;
    }
    // The stacked list stays while you pick chats; a collapsed chat makes room for the one opened.
    if (stacked && split === 1) keepSplit(DEFAULT_LIST_SPLIT);
    // Two chats need the board's space.
    if (beside && place === "beside" && panes.length > 0) onModeChange("cover");
    actions.open(chat, place);
  };
  const pickLayout = (next: GalaxyPaneLayout) => {
    if (beside && next > 1) onModeChange("cover");
    // The chats you are most likely to want next to these: the ones at work, then the newest.
    const rank = { waiting: 0, running: 1, error: 2, idle: 3 } as const;
    galaxyPanes.setLayout(
      windowId,
      next,
      threads
        .filter((thread) => thread.settledOverride !== "settled")
        .toSorted((a, b) => rank[deriveThreadStatusKind(a)] - rank[deriveThreadStatusKind(b)])
        .map((thread) => ({ environmentId: thread.environmentId, threadId: thread.id })),
    );
    if (activeId === null) onShow();
  };

  const clampWidth = (next: number) => {
    const room = (asideRef.current?.parentElement?.clientWidth ?? 0) - MIN_BOARD_WIDTH_PX;
    return Math.round(Math.max(MIN_WIDTH_PX, Math.min(next, room)));
  };
  const onResizeMove = (event: ReactPointerEvent) => {
    if (resize.current === null) return;
    setWidth(clampWidth(resize.current.startWidth + event.clientX - resize.current.startX));
  };
  const onResizeEnd = () => {
    if (resize.current === null) return;
    resize.current = null;
    try {
      localStorage.setItem(WIDTH_STORAGE_KEY, String(width));
    } catch {
      // Without storage the width lasts until the page closes.
    }
  };

  const onSplitMove = (event: ReactPointerEvent) => {
    if (splitDrag.current === null) return;
    const by = (event.clientY - splitDrag.current.startY) / splitDrag.current.room;
    setSplit(clampSplit(splitDrag.current.startSplit + by));
  };
  const onSplitEnd = () => {
    if (splitDrag.current === null) return;
    splitDrag.current = null;
    keepSplit(split);
  };
  const onSplitKey = (event: ReactKeyboardEvent) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    keepSplit(split + (event.key === "ArrowDown" ? SPLIT_KEY_STEP : -SPLIT_KEY_STEP));
  };

  const listLabel = showList ? gt`Hide the chat list` : gt`Show the chat list`;
  const style: CSSProperties = beside
    ? { ...themeStyle, width, maxWidth: `calc(100% - ${MIN_BOARD_WIDTH_PX}px)` }
    : themeStyle;

  return (
    <aside
      ref={asideRef}
      aria-label={gt({ context: "sidebar with a chat thread" })`Chat`}
      data-galaxy-chat-dock={mode}
      data-ge-theme={theme.id}
      className={cn(
        // oxlint-disable-next-line shadcn/no-unknown-classes -- GE workspace classes are defined in ./galaxyTheme.css
        "ge-theme-root ge-chat-workspace dark @container flex min-h-0 min-w-0 flex-col overflow-hidden",
        beside
          ? "relative h-full shrink-0 border-r border-(--line-strong)"
          : "absolute inset-0 z-40",
      )}
      style={style}
    >
      <PortalContainerContext value={popups ?? undefined}>
        <WorkspacePageHeader
          // Next to the board, the window's own buttons are over the board.
          electron={mode === "cover" || mode === "window"}
          data-galaxy-chat-bar=""
          className={cn(
            "h-10! min-h-10! gap-1.5 border-b border-(--line-strong) bg-(--bg-deck) @max-md:gap-0.5 @max-md:pr-1!",
            // Only a Mac has its window buttons on this side.
            !(isElectron && isMacPlatform(navigator.platform)) && "pl-0!",
          )}
        >
          <SharedTooltipTrigger
            side="bottom"
            label={listLabel}
            render={
              <button
                ref={listToggleRef}
                type="button"
                aria-label={listLabel}
                aria-expanded={showList}
                aria-controls={listId}
                data-galaxy-toggle-threads=""
                className="flex h-full w-10 shrink-0 cursor-pointer items-center justify-center text-(--ink-secondary) hover:bg-(--bg-surface-2) aria-expanded:bg-(--th-accent) aria-expanded:text-(--n-0)"
                onClick={() => {
                  const next = !showList;
                  setListOpen(next);
                  // A list dragged flat still needs somewhere to appear when it is shown again.
                  if (next && split === 0) keepSplit(DEFAULT_LIST_SPLIT);
                }}
              >
                <ListIcon className="size-4" aria-hidden="true" />
              </button>
            }
          />
          {screenSwitch ? (
            <div
              role="group"
              aria-label={gt`Screen mode`}
              data-galaxy-screen-switch=""
              className="flex shrink-0 items-center rounded-xs border border-(--line-default)"
            >
              <BarButton
                label={gt`Switch this screen to Main`}
                active={false}
                onClick={screenSwitch.onMain}
                data-galaxy-screen-kind="main"
                className="border-0 px-1.5"
              >
                {gt`Main`}
              </BarButton>
              <BarButton
                label={gt({ context: "the part of the app with the chats" })`Chat`}
                active={true}
                onClick={() => undefined}
                data-galaxy-screen-kind="chat"
                className="border-0 px-1.5"
              >
                {gt({ context: "the part of the app with the chats" })`Chat`}
              </BarButton>
            </div>
          ) : (
            <span className="shrink-0 px-1 font-(family-name:--ge-font-display) text-lg font-bold tracking-wide text-(--ink-primary) uppercase @max-4xl:hidden">
              {gt({ context: "the part of the app with the chats" })`Chat`}
            </span>
          )}
          {beside ? null : <LayoutPicker layout={layout} onPick={pickLayout} />}
          <GalaxyLayoutMenu
            windowId={windowId}
            onNewWindow={onNewWindow && (() => onNewWindow())}
          />
          {waiting.length > 0 ? (
            <WaitingChats panes={waiting} titleOf={titleOf} onShow={actions.activate} />
          ) : null}
          <span className="min-w-0 flex-1" />
          {working > 0 ? (
            <span className="shrink-0 text-xs font-bold text-(--info-65) uppercase tabular-nums @max-6xl:hidden">
              {gt`${{ count: working }} working`}
            </span>
          ) : null}
          <BarButton
            label={gt`Find or open a chat`}
            shortcut={shortcutLabelForCommand(keybindings, "commandPalette.toggle")}
            onClick={() => openCommandPalette()}
            // The narrowest chat has no room for it, and a window of its own also has the layouts in
            // this bar. Its key and the list still find chats.
            className={beside ? "@max-[25rem]:hidden!" : "@max-2xl:hidden!"}
          >
            <SearchIcon className="size-3.5" aria-hidden="true" />
            <span className="@max-6xl:hidden">{gt({
              context: "button that opens search",
            })`Find`}</span>
          </BarButton>
          <GalaxyReadAloud threadRef={activeRef} threadKey={activeKey} />
          <GalaxyAccountBadge />
          <GalaxyProvidersBadge />
          {environmentId ? <GalaxyPairButton key={environmentId} sourceId={environmentId} /> : null}
          <BarButton
            label={gt`New chat`}
            shortcut={shortcutLabelForCommand(keybindings, "chat.new")}
            onClick={onNewChat}
            data-galaxy-header-new-chat=""
          >
            <PlusIcon className="size-3.5" aria-hidden="true" />
            <span className="@max-6xl:hidden">{gt`New chat`}</span>
          </BarButton>
          <BarButton
            label={gt`New browser`}
            aria-disabled={disabled}
            aria-description={
              disabled && !opening ? gt`Browser unavailable in this workspace` : undefined
            }
            className="aria-disabled:opacity-50 focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => void openBrowser()}
            data-galaxy-header-new-browser=""
          >
            <GlobeIcon className="size-3.5" aria-hidden="true" />
            <span className="@max-6xl:hidden">{gt`New browser`}</span>
          </BarButton>
          <BarButton
            label={gt`Usage`}
            onClick={onOpenUsage}
            aria-haspopup="dialog"
            data-galaxy-header-usage=""
            // Only where the rest of the bar leaves room. The board has the same button.
            className={beside ? "@max-[26rem]:hidden!" : "@max-4xl:hidden!"}
          >
            <GaugeIcon className="size-3.5" aria-hidden="true" />
          </BarButton>
          {onPopOut ? (
            <BarButton
              label={mode === "window" ? gt`Back to the main window` : gt`Open in its own window`}
              onClick={onPopOut}
              data-galaxy-dock-float=""
              {...(mode === "window" ? { className: "@max-[30rem]:hidden!" } : {})}
            >
              {mode === "window" ? (
                <ArrowLeftToLineIcon className="size-3.5" aria-hidden="true" />
              ) : (
                <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
              )}
            </BarButton>
          ) : null}
          {!beside && onToggleFullscreen ? (
            <BarButton
              label={fullscreen ? gt`Exit full screen` : gt`Enter full screen`}
              active={fullscreen === true}
              onClick={onToggleFullscreen}
              data-galaxy-screen-fullscreen=""
            >
              {fullscreen ? (
                <MinimizeIcon className="size-3.5" aria-hidden="true" />
              ) : (
                <MaximizeIcon className="size-3.5" aria-hidden="true" />
              )}
            </BarButton>
          ) : null}
          {mode === "window" && onCloseWindow ? (
            <BarButton label={gt`Close window`} onClick={onCloseWindow} data-galaxy-window-close="">
              <XIcon className="size-3.5" aria-hidden="true" />
            </BarButton>
          ) : null}
          {beside ? (
            <>
              <BarButton
                label={gt`Use the whole window for chats`}
                onClick={() => onModeChange("cover")}
                data-galaxy-chat-cover=""
              >
                <Maximize2Icon className="size-3.5" aria-hidden="true" />
              </BarButton>
              <BarButton label={gt`Close chat`} onClick={onClose} data-galaxy-dock-close="">
                <XIcon className="size-3.5" aria-hidden="true" />
              </BarButton>
            </>
          ) : mode === "cover" ? (
            <>
              {canStayBeside ? (
                <BarButton
                  label={gt`Show the board beside one chat`}
                  onClick={() => onModeChange("beside")}
                  data-galaxy-chat-beside=""
                >
                  <PanelLeftIcon className="size-3.5" aria-hidden="true" />
                </BarButton>
              ) : null}
              <BarButton label={gt`Back to board`} onClick={onClose} data-galaxy-dock-close="">
                <MonitorIcon className="size-3.5" aria-hidden="true" />
                <span className="@max-2xl:hidden">
                  {gt({ context: "the Galaxy board behind the chat" })`Board`}
                </span>
              </BarButton>
            </>
          ) : null}
        </WorkspacePageHeader>

        {/* oxlint-disable-next-line shadcn/no-unknown-classes -- .ge-dock-body selector is defined in ./galaxyTheme.css */}
        <div ref={bodyRef} className={cn("ge-dock-body relative min-w-0", listFits && "flex-row!")}>
          <div
            id={listId}
            hidden={!showList}
            role="region"
            aria-label={gt`Chats`}
            data-galaxy-chat-threads=""
            className={cn(
              showList && "flex min-h-0 flex-col bg-(--bg-deck)",
              showList &&
                (listFits
                  ? cn("shrink-0 border-r border-(--line-strong)", folded && "w-13")
                  : cn(
                      "overflow-hidden",
                      split > 0 && "border-b border-(--line-strong)",
                      // oxlint-disable-next-line shadcn/no-unknown-classes -- .ge-dock-list-flat selector is defined in ./galaxyTheme.css
                      split === 0 && "ge-dock-list-flat",
                    )),
            )}
            style={
              showList && stacked
                ? { flexGrow: split, flexBasis: 0 }
                : showList && !folded
                  ? { width: listWidth }
                  : undefined
            }
          >
            <ChatSlots
              value={{
                ids: visible.map((pane) => pane.id),
                place: (threadRef, id) => actions.openIn({ kind: "server", threadRef }, id),
              }}
            >
              <GalaxyThreadList
                onOpen={openChat}
                activeThreadKey={activeKey}
                visibleThreadKeys={visible.map((pane) => targetKey(pane.target))}
                openThreadKeys={panes.map((pane) => targetKey(pane.target))}
                folded={folded}
                onFoldedChange={listFits ? setFolded : undefined}
                visible={showList}
                ticketNames={ticketNames}
                onNewChat={onNewChat}
                onClose={() => {
                  setListOpen(false);
                  listToggleRef.current?.focus();
                }}
              />
            </ChatSlots>
          </div>
          {listFits && showList && !folded && (
            <div
              ref={drag.ref}
              onPointerDown={drag.onPointerDown}
              onPointerMove={drag.onPointerMove}
              onPointerUp={drag.onPointerUp}
              onPointerCancel={drag.onPointerCancel}
              onLostPointerCapture={drag.onLostPointerCapture}
              role="separator"
              tabIndex={0}
              aria-label={gt`Resize the chat list`}
              aria-controls={listId}
              aria-orientation="vertical"
              aria-valuemin={minList}
              aria-valuemax={maxList}
              aria-valuenow={listWidth}
              className="flex w-2 shrink-0 cursor-col-resize touch-none items-center justify-center hover:bg-(--accent-25) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onKeyDown={(event) => {
                const step = event.shiftKey ? 48 : 12;
                switch (event.key) {
                  case "ArrowLeft":
                    keepWidth(listWidth - step);
                    break;
                  case "ArrowRight":
                    keepWidth(listWidth + step);
                    break;
                  case "Home":
                    keepWidth(minList);
                    break;
                  case "End":
                    keepWidth(maxList);
                    break;
                  default:
                    return;
                }
                event.preventDefault();
                event.stopPropagation();
              }}
            >
              <span className="pointer-events-none h-12 w-1 rounded-full bg-(--line-strong)" />
            </div>
          )}
          {stacked && showList ? (
            <div
              ref={splitRef}
              role="separator"
              tabIndex={0}
              aria-orientation="horizontal"
              aria-label={gt`Resize the chat list`}
              aria-valuenow={Math.round(split * 100)}
              aria-valuemin={0}
              aria-valuemax={100}
              data-galaxy-list-split=""
              className="h-2 shrink-0 cursor-row-resize touch-none rounded-full outline-none select-none hover:bg-(--accent-50) focus-visible:bg-(--accent-65) active:bg-(--accent-65) any-pointer-coarse:h-4"
              onKeyDown={onSplitKey}
              onDoubleClick={() => keepSplit(0.5)}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                const room =
                  (bodyRef.current?.clientHeight ?? 0) - (splitRef.current?.clientHeight ?? 0);
                if (room <= 0) return;
                splitDrag.current = { startY: event.clientY, startSplit: split, room };
              }}
              onPointerMove={onSplitMove}
              onPointerUp={onSplitEnd}
              onPointerCancel={onSplitEnd}
            />
          ) : null}
          <div
            className={cn(
              "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
              // oxlint-disable-next-line shadcn/no-unknown-classes -- .ge-dock-chat-flat selector is defined in ./galaxyTheme.css
              stacked && showList && split === 1 && "ge-dock-chat-flat",
            )}
            style={stacked && showList ? { flexGrow: 1 - split, flexBasis: 0 } : undefined}
          >
            <GalaxyChatPanes
              windowId={windowId}
              single={beside}
              covered={covered}
              actions={actions}
              onNewWindow={onNewWindow}
              onMove={onMove}
              onNeedsRoom={() => {
                if (beside) onModeChange("cover");
              }}
            />
          </div>
        </div>

        {beside ? (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={gt`Resize chat panel`}
            data-galaxy-dock-resize=""
            // oxlint-disable-next-line shadcn/no-unknown-classes -- .ge-dock-grip selector is defined in ./galaxyTheme.css
            className="ge-dock-grip touch-none"
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              resize.current = {
                startX: event.clientX,
                startWidth: asideRef.current?.offsetWidth ?? width,
              };
            }}
            onPointerMove={onResizeMove}
            onPointerUp={onResizeEnd}
            onPointerCancel={onResizeEnd}
          />
        ) : null}
      </PortalContainerContext>
      {createPortal(
        <div
          ref={setPopups}
          // Menus and dialogs opened from a chat take its colors from here.
          className="ge-theme-root dark"
          style={themeStyle}
          data-galaxy-chat-popups=""
        />,
        popupHost,
      )}
      {mode === "window" ? (
        <GalaxyNeedsYou
          side="right"
          place={needsYouPlace}
          onOpenChat={(threadRef) => openChat({ kind: "server", threadRef }, "here")}
        />
      ) : null}
    </aside>
  );
}
