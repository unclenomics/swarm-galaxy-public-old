import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";

import { resolvePostMessageOrigin } from "../../lib/gamepadNav";
import { GalaxyFieldDictation } from "./GalaxyFieldDictation";
import { OwnerWindowContext } from "../../lib/ownerWindow";
import { GALAXY_VIEW_NAME } from "../../state/galaxy";
import { preparePopoutDocument } from "../../threadPopoutStore";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { PortalContainerContext } from "../ui/portal-container";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { GalaxyWindowCloseButton } from "./GalaxyWindowCloseButton";
import { galaxyPanes, saveUnlessQuitting, useGalaxyPaneStore } from "./galaxyPaneStore";
import { buildGalaxyThemeStyle, useGalaxyTheme } from "./galaxyTheme";
import type { GalaxyView } from "./galaxyViewState";

/** `chat` has the main chats. Every other Chat window has its own, under its id. */
type OtherChat = `chat:${string}`;
export type GalaxyWindowView = "galaxy" | "chat" | "backlog" | OtherChat;
type Secondary = Exclude<GalaxyWindowView, "galaxy">;
type Pane = {
  readonly name: string;
  readonly window: Window;
  readonly root: HTMLElement;
  readonly popups: HTMLElement;
  readonly dispose: () => void;
};
type Panes = Partial<Record<Secondary, Pane>>;

const otherChat = (id: string): OtherChat => `chat:${id}`;
const isOtherChat = (view: string): view is OtherChat => view.startsWith("chat:");

let openedWindows = 0;
// The desktop app finds a window's place on the monitors by what comes after the tilde.
function nextWindowName(view: Secondary) {
  if (view === "backlog") return "sg-workspace-backlog";
  openedWindows += 1;
  const name = `sg-workspace-chat-${openedWindows}`;
  return view === "chat" ? name : `${name}~${view.slice("chat:".length)}`;
}

function showTab(host: Window, tab: "galaxy" | "backlog") {
  const frame = host.document.querySelector<HTMLIFrameElement>("iframe[data-galaxy-board-frame]");
  if (!frame?.contentWindow) return;
  const origin = resolvePostMessageOrigin(frame.src, window.location.href);
  if (origin !== "*") frame.contentWindow.postMessage({ type: "sg-workspace-show", tab }, origin);
}

export function useGalaxyWindows({
  enabled,
  chatWindow,
  onChatWindow,
  onChatDocked,
  onChatsBack,
}: {
  readonly enabled: boolean;
  readonly chatWindow: GalaxyView["chatWindow"];
  /** The user took the main chats out into their own window, or put them back. */
  readonly onChatWindow: (chatWindow: NonNullable<GalaxyView["chatWindow"]>) => void;
  /** Losing the second monitor put chats back beside the board. */
  readonly onChatDocked: () => void;
  /** A Chat window closed, and its chats are among the main ones now. */
  readonly onChatsBack: (chatsShown: boolean) => void;
}) {
  const [count, setCount] = useState(() => (window.desktopBridge?.onGalaxyDisplays ? 0 : 1));
  const [panes, setPanes] = useState<Panes>({});
  const controls = useRef<{
    ensure: (view: Secondary) => Promise<boolean>;
    raise: (view: Secondary) => boolean;
    close: (view: Secondary) => void;
    popOutChat: () => Promise<boolean>;
    dockChat: () => void;
    hasKeyboard: (view: GalaxyWindowView) => boolean;
  } | null>(null);
  const handleChatDocked = useEffectEvent(onChatDocked);
  const handleChatsBack = useEffectEvent(onChatsBack);
  const wantsChatWindow = useEffectEvent((monitors: number) =>
    monitors < 2 ? chatWindow?.one === true : chatWindow?.more !== false,
  );
  const rememberChatWindow = useEffectEvent((monitors: number, wanted: boolean) =>
    onChatWindow({ ...chatWindow, [monitors < 2 ? "one" : "more"]: wanted }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bind the native display subscription and own each about:blank window for the lifetime of the board
  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!enabled) return;
    if (!bridge?.onGalaxyDisplays) {
      // A browser page has one window.
      galaxyPanes.foldWindows(() => true);
      return;
    }
    let active = true;
    let monitors = 0;
    const current: Panes = {};
    const opening = new Map<Secondary, Promise<boolean>>();
    const viewsOf = () => Object.keys(current) as Secondary[];
    const openPanes = () => Object.values(current).filter((pane) => pane !== undefined);
    const open = async (view: Secondary, isRequested: () => boolean) => {
      // Chromium can still associate a closing window with its old name.
      const name = nextWindowName(view);
      await bridge.allowThreadPopout(name);
      if (!active || !isRequested()) return false;
      const child = window.open("about:blank", name, "popup");
      if (!child) return false;
      try {
        const stop = preparePopoutDocument(child.document, name);
        const root = child.document.body.appendChild(document.createElement("div"));
        const popups = child.document.body.appendChild(document.createElement("div"));
        const dispose = () => {
          if (current[view]?.window !== child) return;
          stop();
          delete current[view];
          if (!active) return;
          setPanes({ ...current });
          if (isOtherChat(view)) chatsBack(view);
        };
        current[view] = { name, window: child, root, popups, dispose };
        child.addEventListener("pagehide", dispose, { once: true });
        setPanes({ ...current });
        return true;
      } catch (error) {
        child.close();
        throw error;
      }
    };
    /** After a Chat window closed by itself. Its chats are not lost with it. */
    const chatsBack = (view: OtherChat) => {
      const id = view.slice("chat:".length);
      const { windows } = useGalaxyPaneStore.getState();
      if (!windows.some((entry) => entry.id === id && !entry.folded)) return;
      saveUnlessQuitting();
      galaxyPanes.closeWindow(id);
      handleChatsBack(current.chat !== undefined);
    };
    const ensure = (view: Secondary) => {
      const pane = current[view];
      if (pane && !pane.window.closed) return Promise.resolve(true);
      pane?.dispose();
      const previousOpen = opening.get(view);
      if (previousOpen) return previousOpen;
      const isRequested = () => opening.get(view) === result;
      const result: Promise<boolean> = open(view, isRequested)
        .catch(() => false)
        .finally(() => {
          if (isRequested()) opening.delete(view);
        });
      opening.set(view, result);
      return result;
    };
    const close = (view: Secondary) => {
      const pane = current[view];
      opening.delete(view);
      // Move the chat first: a closed window no longer knows where the caret was.
      flushSync(() => pane?.dispose());
      pane?.window.close();
    };
    /** Opens a window for every Chat window there should be, and closes the others. */
    const matchWindows = () => {
      const wanted = new Set(
        useGalaxyPaneStore
          .getState()
          .windows.filter((entry) => !entry.folded)
          .map((entry) => otherChat(entry.id)),
      );
      for (const view of new Set([...viewsOf(), ...opening.keys()])) {
        if (isOtherChat(view) && !wanted.has(view)) close(view);
      }
      for (const view of wanted) {
        if (current[view] || opening.has(view)) continue;
        void ensure(view).then((opened) => {
          // Its chats stay within reach when the computer gives it no window.
          if (active && !opened && !opening.has(view)) {
            galaxyPanes.foldWindows((entry) => otherChat(entry.id) === view);
          }
        });
      }
    };
    /** With one monitor, a separate Chat window would only cover the board. */
    const foldForOneMonitor = () => {
      const { windows } = useGalaxyPaneStore.getState();
      if (!windows.some((entry) => !entry.folded && !entry.onOneMonitor)) return false;
      flushSync(() => galaxyPanes.foldWindows((entry) => !entry.onOneMonitor));
      return true;
    };
    const dock = () => {
      const inUse = [window, ...openPanes().map((pane) => pane.window)].some((host) =>
        host.document.hasFocus(),
      );
      const hadChat = current.chat !== undefined || opening.has("chat");
      if (hadChat) {
        handleChatDocked();
        close("chat");
      }
      const folded = foldForOneMonitor();
      if (folded && !hadChat) handleChatDocked();
      // Another board window may have landed on top of the main one.
      if (inUse && (hadChat || folded)) void bridge.revealWindow();
    };
    controls.current = {
      ensure,
      raise: (view) => {
        const pane = current[view];
        if (!pane || pane.window.closed) return opening.has(view);
        if (view === "backlog") showTab(pane.window, "backlog");
        void bridge.revealThreadPopout(pane.name);
        return true;
      },
      close,
      popOutChat: () => {
        rememberChatWindow(monitors, true);
        return ensure("chat");
      },
      dockChat: () => {
        // An explicit dock or close takes precedence over later display changes.
        rememberChatWindow(monitors, false);
        close("chat");
      },
      hasKeyboard: (view) =>
        (view === "galaxy" ? window : current[view]?.window)?.document.hasFocus() === true,
    };
    const stopMatching = useGalaxyPaneStore.subscribe((state, previous) => {
      if (state.windows === previous.windows || monitors === 0) return;
      matchWindows();
    });
    const unsubscribe = bridge.onGalaxyDisplays((next) => {
      const previous = monitors;
      monitors = next;
      setCount(next);
      if (next < 2) {
        // The desktop moves the Backlog window on screen, which keeps whatever is open in it.
        if (previous >= 2) dock();
        else if (previous === 0) {
          galaxyPanes.foldWindows((entry) => !entry.onOneMonitor);
          if (wantsChatWindow(next)) void ensure("chat");
        }
      } else {
        // The main chats first, so the others get the monitors they leave free.
        if (previous < 2 && wantsChatWindow(next)) void ensure("chat");
        galaxyPanes.unfoldWindows();
      }
      if (previous < 3 && next >= 3) void ensure("backlog");
      matchWindows();
    });
    return () => {
      active = false;
      controls.current = null;
      setPanes({});
      unsubscribe();
      stopMatching();
      for (const pane of openPanes()) {
        pane.dispose();
        pane.window.close();
      }
    };
  }, [enabled]);

  const raise = (view: Secondary) => controls.current?.raise(view) ?? false;
  const select = async (view: GalaxyWindowView, openDock: () => void) => {
    if (view !== "galaxy") {
      if (raise(view)) {
        if (view === "chat") openDock();
        return;
      }
      if (view === "backlog" && count >= 3 && (await controls.current?.ensure(view))) return;
    }
    void window.desktopBridge?.revealWindow();
    if (view === "chat") openDock();
    else if (view === "galaxy" || view === "backlog") showTab(window, view);
  };
  const hasWindows = enabled && window.desktopBridge?.onGalaxyDisplays !== undefined;

  return {
    chat: panes.chat,
    backlog: panes.backlog,
    /** The window of one of the other Chat windows. */
    otherChat: (id: string) => panes[otherChat(id)],
    raise,
    /** Brings the window with these chats to the front, unless the user is in it already. */
    revealChats: (windowId: string | null) => {
      const view: Secondary = windowId === null ? "chat" : otherChat(windowId);
      const host: GalaxyWindowView = windowId === null && !panes.chat ? "galaxy" : view;
      if (controls.current === null || controls.current.hasKeyboard(host)) return;
      if (host === "galaxy") {
        // From another program, only a notification the user clicks brings this one forward.
        const inOther = (Object.keys(panes) as Secondary[]).some(
          (other) => controls.current?.hasKeyboard(other) === true,
        );
        if (inOther) void window.desktopBridge?.revealWindow();
        return;
      }
      raise(view);
    },
    select,
    /** Puts the main chats back into the main window. */
    dockChat: () => controls.current?.dockChat(),
    close: (view: Secondary) => controls.current?.close(view),
    popOutChat: hasWindows
      ? () => controls.current?.popOutChat() ?? Promise.resolve(false)
      : undefined,
    hasWindows,
    oneMonitor: count < 2,
    ready: count !== 0,
    multiple: count > 1 || Object.values(panes).some(Boolean),
  };
}

type SelectView = (view: GalaxyWindowView) => void;

export function GalaxyWindowBar({
  view,
  select,
  onClose,
}: {
  view: GalaxyWindowView;
  select: SelectView;
  onClose?: () => void;
}) {
  const theme = useGalaxyTheme();
  const gt = useGT();
  const windows = useGalaxyPaneStore((state) => state.windows);
  const tabs: ReadonlyArray<{ readonly view: GalaxyWindowView; readonly label: string }> = [
    { view: "galaxy", label: GALAXY_VIEW_NAME },
    { view: "chat", label: gt`Chat` },
    ...windows.flatMap((entry, index) =>
      entry.folded ? [] : [{ view: otherChat(entry.id), label: gt`Chat ${{ number: index + 2 }}` }],
    ),
    { view: "backlog", label: gt`Backlog` },
  ];
  return (
    <WorkspacePageHeader
      electron
      data-galaxy-window={view}
      style={buildGalaxyThemeStyle(theme)}
      className="ge-theme-root gap-1 border-b border-(--line-strong) bg-(--bg-deck) px-2"
    >
      {view !== "galaxy" ? <title>{tabs.find((tab) => tab.view === view)?.label}</title> : null}
      {tabs.map((tab) => (
        <button
          key={tab.view}
          type="button"
          aria-current={tab.view === view ? "page" : undefined}
          className="min-w-0 truncate rounded-xs border border-transparent px-2 py-1 font-(family-name:--ge-font-mono) text-xs font-bold text-(--ink-secondary) hover:bg-(--bg-surface) focus-visible:outline-2 focus-visible:outline-(--accent-65) aria-[current=page]:border-(--accent-50) aria-[current=page]:bg-(--accent-15) aria-[current=page]:text-(--accent-80)"
          onClick={() => select(tab.view)}
        >
          {tab.label}
        </button>
      ))}
      {onClose ? (
        <div className="ml-auto">
          <GalaxyWindowCloseButton onClose={onClose} />
        </div>
      ) : null}
    </WorkspacePageHeader>
  );
}

export function GalaxyWindow({
  pane,
  view,
  select,
  onClose,
  children,
}: {
  pane: Pane;
  view: Secondary;
  select: SelectView;
  onClose: () => void;
  children: ReactNode;
}) {
  return createPortal(
    <OwnerWindowContext value={pane.window}>
      <PortalContainerContext value={pane.popups}>
        <SharedTooltipProvider>
          <GalaxyFieldDictation />
          <div className="flex h-dvh min-h-0 flex-col overflow-hidden bg-background text-foreground">
            <GalaxyWindowBar
              view={view}
              select={select}
              {...(window.desktopBridge?.closeMainWindow ? { onClose } : {})}
            />
            <div className="relative min-h-0 min-w-0 flex-1">{children}</div>
          </div>
        </SharedTooltipProvider>
      </PortalContainerContext>
    </OwnerWindowContext>,
    pane.root,
  );
}
