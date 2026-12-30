import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";

import { useStableCallback } from "../../hooks/useStableCallback";

import { OwnerWindowContext } from "../../lib/ownerWindow";
import { preparePopoutDocument } from "../../threadPopoutStore";
import { PortalContainerContext } from "../ui/portal-container";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { GalaxyFieldDictation } from "./GalaxyFieldDictation";
import { galaxyPanes, saveUnlessQuitting, useGalaxyPaneStore } from "./galaxyPaneStore";
import {
  isScreenChatId,
  resolveActiveScreens,
  type GalaxyScreenId,
  type SavedGalaxyScreens,
} from "./galaxyScreens";
import type { GalaxyView } from "./galaxyViewState";

/** `chat` is Screen 2's saved placement, `backlog` is Screen 3's, and `chat:<id>` is an extra Chat window. */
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
// The desktop app keeps saved monitor places keyed by `galaxy`, `chat`, `backlog`, or what comes after `~`.
function nextWindowName(view: Secondary) {
  openedWindows += 1;
  if (view === "backlog") return `sg-workspace-backlog-${openedWindows}`;
  const name = `sg-workspace-chat-${openedWindows}`;
  return view === "chat" ? name : `${name}~${view.slice("chat:".length)}`;
}

export function useGalaxyWindows({
  enabled,
  chatWindow,
  screens,
  onChatWindow,
  onChatDocked,
  onChatsBack,
}: {
  readonly enabled: boolean;
  readonly chatWindow: GalaxyView["chatWindow"];
  readonly screens: SavedGalaxyScreens | undefined;
  /** The user took the main chats out into their own window, or put them back. */
  readonly onChatWindow: (chatWindow: NonNullable<GalaxyView["chatWindow"]>) => void;
  /** Losing a monitor put chats back into the main window. */
  readonly onChatDocked: () => void;
  /** A Chat window closed, and its chats are among the main ones now. */
  readonly onChatsBack: (chatsShown: boolean) => void;
}) {
  const [count, setCount] = useState(() => (window.desktopBridge?.onGalaxyDisplays ? 0 : 1));
  const [mainHidden, setMainHidden] = useState(false);
  const [panes, setPanes] = useState<Panes>({});
  const initialGalaxyFullscreen =
    window.desktopBridge?.getWindowFullscreenState?.() ??
    (typeof document !== "undefined" && document.fullscreenElement !== null);
  const [fullscreenByView, setFullscreenByView] = useState<
    Partial<Record<GalaxyWindowView, boolean>>
  >(() => ({ galaxy: initialGalaxyFullscreen }));
  const fullscreenRef = useRef<Partial<Record<GalaxyWindowView, boolean>>>({
    galaxy: initialGalaxyFullscreen,
  });

  const setViewFullscreen = useStableCallback((view: GalaxyWindowView, value: boolean) => {
    fullscreenRef.current = { ...fullscreenRef.current, [view]: value };
    setFullscreenByView((current) =>
      current[view] === value ? current : { ...current, [view]: value },
    );
  });

  const controls = useRef<{
    addScreen: () => Promise<boolean>;
    removeScreen: (view: "galaxy" | "chat" | "backlog") => Promise<boolean>;
    ensure: (view: Secondary) => Promise<boolean>;
    raise: (view: Secondary) => boolean;
    close: (view: Secondary) => void;
    popOutChat: () => Promise<boolean>;
    dockChat: () => void;
    hasKeyboard: (view: GalaxyWindowView) => boolean;
    toggleFullscreen: (view: GalaxyWindowView) => Promise<void>;
  } | null>(null);
  const handleChatDocked = useEffectEvent(onChatDocked);
  const handleChatsBack = useEffectEvent(onChatsBack);
  const savedScreens = useEffectEvent(() => screens);
  const wantsScreen2 = useEffectEvent((monitors: number) =>
    monitors < 2
      ? chatWindow?.one === true
      : screens?.["2"]?.kind === "main" || chatWindow?.more !== false,
  );
  const rememberChatWindow = useEffectEvent((monitors: number, wanted: boolean) =>
    onChatWindow({ ...chatWindow, [monitors < 2 ? "one" : "more"]: wanted }),
  );

  // Track main window fullscreen state (both native desktop fullscreen and browser HTML fullscreen).
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to main window fullscreen changes
  useEffect(() => {
    const syncHtml = () => {
      if (window.desktopBridge?.setWindowFullscreen) return;
      setViewFullscreen("galaxy", document.fullscreenElement !== null);
    };
    const offNative = window.desktopBridge?.onWindowFullscreenStateChange?.((fs) => {
      setViewFullscreen("galaxy", fs);
    });
    document.addEventListener("fullscreenchange", syncHtml);
    return () => {
      offNative?.();
      document.removeEventListener("fullscreenchange", syncHtml);
    };
  }, [setViewFullscreen]);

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
    // Keep explicit removals separate from temporary monitor disconnects.
    const preference = (view: string) => "swarm-galaxy:removed-screen:" + view;
    const removed = (view: string) => localStorage.getItem(preference(view)) === "1";
    const remember = (view: string, hidden: boolean) => {
      if (hidden) localStorage.setItem(preference(view), "1");
      else localStorage.removeItem(preference(view));
    };
    let hidden = false;
    const markHidden = (value: boolean) => {
      hidden = value;
      setMainHidden(value);
      remember("galaxy", value);
    };
    const reveal = async () => {
      await bridge.revealWindow();
      markHidden(false);
    };
    const offVisibility = bridge.onWindowHiddenStateChange?.((invisible) => {
      if (!invisible && hidden) markHidden(false);
    });
    const hide = async () => {
      const other = current.chat ?? current.backlog;
      if (!other || !(await bridge.hideGalaxyMain?.(other.name))) return false;
      markHidden(true);
      if (!active || (!current.chat && !current.backlog)) await reveal();
      return hidden;
    };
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
        const offNativeFs = bridge.onWindowFullscreenStateChange?.((fs) => {
          setViewFullscreen(view, fs);
        }, name);
        const onChildFs = () => {
          if (bridge.setWindowFullscreen) return;
          setViewFullscreen(view, child.document.fullscreenElement !== null);
        };
        child.document.addEventListener("fullscreenchange", onChildFs);
        const dispose = () => {
          if (current[view]?.window !== child) return;
          offNativeFs?.();
          child.document.removeEventListener("fullscreenchange", onChildFs);
          stop();
          delete current[view];
          if (!active) return;
          if (hidden && !current.chat && !current.backlog) void reveal();
          setViewFullscreen(view, false);
          setPanes({ ...current });
          if (isOtherChat(view)) chatsBack(view);
          else if (view === "backlog") foldScreenChats("screen-3");
          else if (view === "chat") foldScreenChats("screen-2");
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
    const foldScreenChats = (screenChatGroupId: string) => {
      const { windows } = useGalaxyPaneStore.getState();
      if (!windows.some((entry) => entry.id === screenChatGroupId && !entry.folded)) return;
      saveUnlessQuitting();
      galaxyPanes.foldWindows((entry) => entry.id === screenChatGroupId);
      handleChatsBack(current.chat !== undefined);
    };
    /** After an extra Chat window closed by itself. Its chats are not lost with it. */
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
    /** Opens a window for every extra Chat window (not owned by screens 1-3), and closes the others. */
    const matchWindows = () => {
      const wanted = new Set(
        useGalaxyPaneStore
          .getState()
          .windows.filter((entry) => !entry.folded && !isScreenChatId(entry.id))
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
    /** With one monitor, separate windows would only cover the board. */
    const foldForOneMonitor = () => {
      const { windows } = useGalaxyPaneStore.getState();
      const shouldFold = (entry: (typeof windows)[number]) =>
        !entry.folded && (isScreenChatId(entry.id) || !entry.onOneMonitor);
      if (!windows.some(shouldFold)) return false;
      flushSync(() => galaxyPanes.foldWindows(shouldFold));
      return true;
    };
    /** Unfolds non-screen windows and any screen chat group whose screen is currently Chat. */
    const unfoldForMonitors = (nextMonitors: number) => {
      const activeIds: GalaxyScreenId[] = ["1"];
      if (nextMonitors >= 2 && !removed("chat") && wantsScreen2(nextMonitors)) activeIds.push("2");
      if (nextMonitors >= 3 && !removed("backlog")) activeIds.push("3");
      const activeScreenChats = new Set(
        resolveActiveScreens(activeIds, savedScreens())
          .filter((entry) => entry.kind === "chat" && entry.chatId !== null)
          .map((entry) => entry.chatId as string),
      );
      galaxyPanes.unfoldWindows(
        (entry) => !isScreenChatId(entry.id) || activeScreenChats.has(entry.id),
      );
      for (const id of activeScreenChats) {
        if (isScreenChatId(id)) galaxyPanes.ensureScreenWindow(id);
      }
    };
    const dock = () => {
      const inUse = [window, ...openPanes().map((pane) => pane.window)].some((host) =>
        host.document.hasFocus(),
      );
      const hadExtra =
        current.chat !== undefined ||
        opening.has("chat") ||
        current.backlog !== undefined ||
        opening.has("backlog");
      if (current.chat !== undefined || opening.has("chat")) {
        handleChatDocked();
        close("chat");
      }
      if (current.backlog !== undefined || opening.has("backlog")) {
        close("backlog");
      }
      const folded = foldForOneMonitor();
      if (folded && !hadExtra) handleChatDocked();
      // Another board window may have landed on top of the main one.
      if (inUse && (hadExtra || folded)) void bridge.revealWindow();
    };
    const toggleFullscreen = async (view: GalaxyWindowView) => {
      const currentFs = fullscreenRef.current[view] === true;
      if (view === "galaxy") {
        if (bridge.setWindowFullscreen) {
          const result = await bridge.setWindowFullscreen(!currentFs);
          setViewFullscreen("galaxy", result);
          return;
        }
        if (document.fullscreenElement) {
          await document.exitFullscreen().catch(() => undefined);
          setViewFullscreen("galaxy", false);
        } else {
          await document.documentElement.requestFullscreen?.().catch(() => undefined);
          setViewFullscreen("galaxy", document.fullscreenElement !== null);
        }
        return;
      }
      const pane = current[view];
      if (!pane || pane.window.closed) return;
      if (bridge.setWindowFullscreen) {
        const result = await bridge.setWindowFullscreen(!currentFs, pane.name);
        setViewFullscreen(view, result);
        return;
      }
      const childDoc = pane.window.document;
      if (childDoc.fullscreenElement) {
        await childDoc.exitFullscreen().catch(() => undefined);
        setViewFullscreen(view, false);
      } else {
        await childDoc.documentElement.requestFullscreen?.().catch(() => undefined);
        setViewFullscreen(view, childDoc.fullscreenElement !== null);
      }
    };
    const addScreen = async () => {
      if (hidden) {
        await reveal();
        return true;
      }
      const view = !current.chat ? "chat" : "backlog";
      if (monitors <= 1 + Number(!!current.chat) + Number(!!current.backlog)) return false;
      if (!(await ensure(view))) return false;
      remember(view, false);
      if (view === "chat") rememberChatWindow(monitors, true);
      const id = view === "chat" ? "2" : "3";
      const screen = resolveActiveScreens(
        ["1", ...(current.chat ? ["2" as const] : []), ...(current.backlog ? ["3" as const] : [])],
        savedScreens(),
      ).find((entry) => entry.id === id);
      if (screen?.kind === "chat" && screen.chatId !== null) {
        galaxyPanes.ensureScreenWindow(screen.chatId);
        galaxyPanes.unfoldWindows((entry) => entry.id === screen.chatId);
      }
      return true;
    };
    controls.current = {
      addScreen,
      removeScreen: async (view) => {
        if (view === "galaxy") return hide();
        if (!current[view] || (hidden && !(view === "chat" ? current.backlog : current.chat)))
          return false;
        remember(view, true);
        close(view);
        if (view === "chat" && !hidden) handleChatDocked();
        return true;
      },
      ensure,
      raise: (view) => {
        const pane = current[view];
        if (!pane || pane.window.closed) return opening.has(view);
        void bridge.revealThreadPopout(pane.name);
        return true;
      },
      close,
      popOutChat: () => {
        remember("chat", false);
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
      toggleFullscreen,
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
        if (previous >= 2) dock();
        else if (previous === 0) {
          galaxyPanes.foldWindows((entry) => isScreenChatId(entry.id) || !entry.onOneMonitor);
          if (wantsScreen2(next)) void ensure("chat");
        }
      } else {
        if (previous < 2 && !removed("chat") && wantsScreen2(next)) void ensure("chat");
        if (previous >= 3 && next < 3) {
          close("backlog");
          galaxyPanes.foldWindows((entry) => entry.id === "screen-3");
        }
        unfoldForMonitors(next);
      }
      if (previous < 3 && next >= 3 && !removed("backlog")) void ensure("backlog");
      if (!previous && next > 1 && removed("galaxy")) {
        void Promise.all(opening.values()).then(() => {
          if (active && (current.chat || current.backlog)) void hide();
        });
      }
      matchWindows();
    });
    return () => {
      active = false;
      controls.current = null;
      setPanes({});
      offVisibility?.();
      if (hidden) {
        setMainHidden(false);
        void bridge.revealWindow();
      }
      unsubscribe();
      stopMatching();
      for (const pane of openPanes()) {
        pane.dispose();
        pane.window.close();
      }
    };
  }, [enabled, setViewFullscreen]);

  const raise = (view: Secondary) => controls.current?.raise(view) ?? false;
  const hasWindows = enabled && window.desktopBridge?.onGalaxyDisplays !== undefined;
  const toggleFullscreen = async (view: GalaxyWindowView) => {
    if (controls.current) {
      await controls.current.toggleFullscreen(view);
      return;
    }
    if (view !== "galaxy") return;
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => undefined);
      setViewFullscreen("galaxy", false);
    } else {
      await document.documentElement.requestFullscreen?.().catch(() => undefined);
      setViewFullscreen("galaxy", document.fullscreenElement !== null);
    }
  };

  return {
    /** Screen 2 window (placement view `chat`). */
    chat: panes.chat,
    /** Screen 3 window (placement view `backlog`). */
    backlog: panes.backlog,
    /** An extra user-opened Chat window. */
    otherChat: (id: string) => panes[otherChat(id)],
    raise,
    /** Brings the window holding `host` to the front, unless it already has the keyboard. */
    revealHost: (host: GalaxyWindowView) => {
      if (controls.current === null || controls.current.hasKeyboard(host)) return;
      if (host === "galaxy") {
        const inOther = (Object.keys(panes) as Secondary[]).some(
          (other) => controls.current?.hasKeyboard(other) === true,
        );
        if (inOther) void window.desktopBridge?.revealWindow();
        return;
      }
      raise(host);
    },
    /** Puts the main chats back into the main window. */
    dockChat: () => controls.current?.dockChat(),
    close: (view: Secondary) => controls.current?.close(view),
    popOutChat: hasWindows
      ? () => controls.current?.popOutChat() ?? Promise.resolve(false)
      : undefined,
    // A board command can arrive before React paints the last window event.
    mainFullscreenNow: () => fullscreenRef.current.galaxy === true,
    isFullscreen: (view: GalaxyWindowView) => fullscreenByView[view] === true,
    toggleFullscreen,
    screenControls:
      hasWindows && window.desktopBridge?.hideGalaxyMain && count > 0
        ? {
            count: Number(!mainHidden) + Number(!!panes.chat) + Number(!!panes.backlog),
            monitors: count,
            add: () => controls.current?.addScreen() ?? Promise.resolve(false),
            remove: (view: "galaxy" | "chat" | "backlog") =>
              controls.current?.removeScreen(view) ?? Promise.resolve(false),
          }
        : null,
    hasWindows,
    monitors: count,
    oneMonitor: count < 2,
    ready: count !== 0,
    multiple: count > 1 || Object.values(panes).some(Boolean),
  };
}

export function GalaxyWindow({
  pane,
  title,
  children,
}: {
  pane: Pane;
  title: string;
  children: ReactNode;
}) {
  return createPortal(
    <OwnerWindowContext value={pane.window}>
      <PortalContainerContext value={pane.popups}>
        <SharedTooltipProvider>
          <GalaxyFieldDictation />
          <title>{title}</title>
          <div className="relative flex h-dvh min-h-0 flex-col overflow-hidden bg-background text-foreground">
            {children}
          </div>
        </SharedTooltipProvider>
      </PortalContainerContext>
    </OwnerWindowContext>,
    pane.root,
  );
}
