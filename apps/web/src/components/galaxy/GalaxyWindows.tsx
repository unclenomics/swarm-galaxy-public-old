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
import { buildGalaxyThemeStyle, useGalaxyTheme } from "./galaxyTheme";

type View = "galaxy" | "chat" | "backlog";
type Secondary = Exclude<View, "galaxy">;
type Pane = {
  readonly name: string;
  readonly window: Window;
  readonly root: HTMLElement;
  readonly popups: HTMLElement;
  readonly dispose: () => void;
};
type Panes = Partial<Record<Secondary, Pane>>;

let openedChatWindows = 0;

function showTab(host: Window, tab: "galaxy" | "backlog") {
  const frame = host.document.querySelector<HTMLIFrameElement>("iframe[data-galaxy-board-frame]");
  if (!frame?.contentWindow) return;
  const origin = resolvePostMessageOrigin(frame.src, window.location.href);
  if (origin !== "*") frame.contentWindow.postMessage({ type: "sg-workspace-show", tab }, origin);
}

/** `onChatDocked` runs when losing the second monitor puts Chat back beside the board. */
export function useGalaxyWindows(enabled: boolean, onChatDocked: () => void) {
  const [count, setCount] = useState(() => (window.desktopBridge?.onGalaxyDisplays ? 0 : 1));
  const [panes, setPanes] = useState<Panes>({});
  const controls = useRef<{
    ensure: (view: Secondary) => Promise<boolean>;
    raise: (view: Secondary) => boolean;
    closeChat: () => void;
  } | null>(null);
  const handleChatDocked = useEffectEvent(onChatDocked);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bind the native display subscription and own each about:blank window for the lifetime of the board
  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!enabled || !bridge?.onGalaxyDisplays) return;
    let active = true;
    let previous = 1;
    const current: Panes = {};
    const opening = new Map<Secondary, Promise<boolean>>();
    // An explicit dock or close takes precedence over later display changes.
    let autoPopOutChat = true;
    const open = async (view: Secondary, isRequested: () => boolean) => {
      // Chromium can still associate a closing window with its old name.
      const name =
        view === "chat" ? `sg-workspace-chat-${++openedChatWindows}` : "sg-workspace-backlog";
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
          if (active) setPanes({ ...current });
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
    const closeChat = () => {
      const chat = current.chat;
      opening.delete("chat");
      // Move the chat first: a closed window no longer knows where the caret was.
      flushSync(() => chat?.dispose());
      chat?.window.close();
    };
    const dockChat = () => {
      if (!current.chat && !opening.has("chat")) return;
      const inUse = [window, ...Object.values(current).map((pane) => pane.window)].some((host) =>
        host.document.hasFocus(),
      );
      handleChatDocked();
      closeChat();
      // Another board window may have landed on top of the main one.
      if (inUse) void bridge.revealWindow();
    };
    controls.current = {
      ensure: (view) => {
        // Popping Chat out by hand asks for its own window again.
        if (view === "chat") autoPopOutChat = true;
        return ensure(view);
      },
      raise: (view) => {
        const pane = current[view];
        if (!pane || pane.window.closed) return opening.has(view);
        if (view === "backlog") showTab(pane.window, "backlog");
        void bridge.revealThreadPopout(pane.name);
        return true;
      },
      closeChat: () => {
        autoPopOutChat = false;
        closeChat();
      },
    };
    const unsubscribe = bridge.onGalaxyDisplays((next) => {
      setCount(next);
      // On the last monitor a separate Chat window would only cover the board. The desktop moves
      // the Backlog window on screen, which keeps whatever is open in it.
      if (previous >= 2 && next < 2) dockChat();
      if (autoPopOutChat && previous < 2 && next >= 2) void ensure("chat");
      if (previous < 3 && next >= 3) void ensure("backlog");
      previous = next;
    });
    return () => {
      active = false;
      controls.current = null;
      setPanes({});
      unsubscribe();
      for (const pane of Object.values(current)) {
        pane.dispose();
        pane.window.close();
      }
    };
  }, [enabled]);

  const raise = (view: Secondary) => controls.current?.raise(view) ?? false;
  const select = async (view: View, openDock: () => void) => {
    if (view !== "galaxy") {
      if (raise(view)) {
        if (view === "chat") openDock();
        return;
      }
      if (view === "backlog" && count >= 3 && (await controls.current?.ensure(view))) return;
    }
    void window.desktopBridge?.revealWindow();
    if (view === "chat") openDock();
    else showTab(window, view);
  };

  return {
    ...panes,
    raise,
    select,
    closeChat: () => controls.current?.closeChat(),
    popOutChat:
      enabled && window.desktopBridge?.onGalaxyDisplays
        ? () => controls.current?.ensure("chat") ?? Promise.resolve(false)
        : undefined,
    ready: count !== 0,
    multiple: count > 1 || Boolean(panes.chat || panes.backlog),
  };
}

type SelectView = (view: View) => void;

export function GalaxyWindowBar({
  view,
  select,
  onClose,
}: {
  view: View;
  select: SelectView;
  onClose?: () => void;
}) {
  const theme = useGalaxyTheme();
  const gt = useGT();
  const labels = { galaxy: GALAXY_VIEW_NAME, chat: gt`Chat`, backlog: gt`Backlog` };
  return (
    <WorkspacePageHeader
      electron
      data-galaxy-window={view}
      style={buildGalaxyThemeStyle(theme)}
      // oxlint-disable-next-line shadcn/no-unknown-classes -- Galaxy theme variables follow the board's palette
      className="ge-theme-root gap-1 border-b border-(--line-strong) bg-(--bg-deck) px-2"
    >
      {view !== "galaxy" ? <title>{labels[view]}</title> : null}
      {(["galaxy", "chat", "backlog"] as const).map((item) => (
        <button
          key={item}
          type="button"
          aria-current={item === view ? "page" : undefined}
          className="min-w-0 truncate rounded-xs border border-transparent px-2 py-1 font-(family-name:--ge-font-mono) text-xs font-bold text-(--ink-secondary) hover:bg-(--bg-surface) focus-visible:outline-2 focus-visible:outline-(--accent-65) aria-[current=page]:border-(--accent-50) aria-[current=page]:bg-(--accent-15) aria-[current=page]:text-(--accent-80)"
          onClick={() => select(item)}
        >
          {labels[item]}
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
  children,
}: {
  pane: Pane;
  view: Secondary;
  select: SelectView;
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
              {...(window.desktopBridge?.closeMainWindow
                ? { onClose: () => pane.window.close() }
                : {})}
            />
            <div className="relative min-h-0 min-w-0 flex-1">{children}</div>
          </div>
        </SharedTooltipProvider>
      </PortalContainerContext>
    </OwnerWindowContext>,
    pane.root,
  );
}
