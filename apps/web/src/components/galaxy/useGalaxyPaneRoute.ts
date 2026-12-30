import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";

import { DraftId } from "../../composerDraftStore";
import { onPaneDraftStarted } from "../../paneDrafts";
import {
  buildDraftThreadRouteParams,
  buildThreadRouteParams,
  type ThreadRouteTarget,
} from "../../threadRoutes";
import { GALAXY_HOME_PATH } from "../sidebar/mainAppLocation";
import { type GalaxyPanePlace, targetKey } from "./galaxyPaneGroup";
import { galaxyPanes, useGalaxyPaneStore } from "./galaxyPaneStore";
import { activePaneOf, type GalaxyPaneMove, type GalaxyWindowId } from "./galaxyPaneWindows";

const activeTarget = () => activePaneOf(useGalaxyPaneStore.getState())?.target ?? null;
const activeId = () => activePaneOf(useGalaxyPaneStore.getState())?.id ?? null;
const windowInUse = () => useGalaxyPaneStore.getState().inUse;

export type GalaxyPaneRoute = ReturnType<typeof useGalaxyPaneRoute>;
/** What the chats of one window can ask for. */
export type GalaxyPaneActions = ReturnType<GalaxyPaneRoute["of"]>;

/**
 * Keeps the page address on the chat in use, both ways. T3 finds the open chat in the address, so
 * its keys, notices and commands follow the active pane, and whatever goes to a chat's address
 * opens that chat in a pane.
 */
export function useGalaxyPaneRoute({
  target,
  paused,
  chatOpen,
  setChatOpen,
  linkPlace,
  reveal,
  onSeveral,
}: {
  readonly target: ThreadRouteTarget | null;
  /** The address belongs to Settings or Usage, over the chats. */
  readonly paused: boolean;
  /** The main chats are shown. Those of other Chat windows always are. */
  readonly chatOpen: boolean;
  readonly setChatOpen: (open: boolean) => void;
  /** Where a chat goes in the main window that something other than the list or a pane opened. */
  readonly linkPlace: GalaxyPanePlace;
  /** Brings the window with these chats to the front. */
  readonly reveal: (windowId: GalaxyWindowId, from?: GalaxyWindowId) => void;
  /** One message went to several models, whose answers need room side by side. */
  readonly onSeveral: () => void;
}) {
  const router = useRouter();
  const goTo = (next: ThreadRouteTarget | null, replace = false) => {
    void (next === null
      ? router.navigate({ to: GALAXY_HOME_PATH, replace })
      : next.kind === "server"
        ? router.navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(next.threadRef),
            replace,
          })
        : router.navigate({
            to: "/draft/$draftId",
            params: buildDraftThreadRouteParams(next.draftId),
            replace,
          }));
  };
  const goToActive = (replace = true) => goTo(activeTarget(), replace);

  // Back and Forward return to a chat instead of adding one beside the others.
  const traversed = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads how the router's history changed, which its location does not say
  useLayoutEffect(
    () =>
      router.history.subscribe(({ action }) => {
        traversed.current =
          action.type === "BACK" || action.type === "FORWARD" || action.type === "GO";
      }),
    [router],
  );

  /** The chat the address named last. */
  const shownKey = useRef<string | null>(null);
  // The last chat was closed, which leaves the workspace open for the next one.
  const staysOpen = useRef(false);
  const started = useRef(false);
  const key = target === null ? null : targetKey(target);
  const follow = useEffectEvent((nextKey: string | null, isOpen: boolean) => {
    // The app does not take the keyboard from another program while it starts.
    const isStart = !started.current;
    started.current = true;
    const lastKey = shownKey.current;
    shownKey.current = nextKey;
    if (target !== null && nextKey !== null) {
      // A new chat never takes the place of the one being read.
      const place = target.kind === "draft" || windowInUse() !== null ? "beside" : linkPlace;
      galaxyPanes.open(target, traversed.current ? "here" : place);
      if (windowInUse() === null && !isOpen) setChatOpen(true);
      if (!isStart) reveal(windowInUse());
      return;
    }
    const { windows } = useGalaxyPaneStore.getState();
    const inOtherWindow = windows.some((entry) =>
      entry.panes.some((pane) => targetKey(pane.target) === lastKey),
    );
    if (lastKey !== null && !inOtherWindow) {
      if (!staysOpen.current) setChatOpen(false);
      staysOpen.current = false;
      return;
    }
    if (isOpen && activeTarget() !== null) goToActive();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the pane store follows the page address, which links, notifications and history change
  useLayoutEffect(() => {
    if (!paused) follow(key, chatOpen);
  }, [chatOpen, key, paused]);

  const showStarted = useEffectEvent(
    (draftId: string, chats: ReadonlyArray<ScopedThreadRef>, keepDraft: boolean) => {
      galaxyPanes.openStarted(DraftId.make(draftId), chats, keepDraft);
      if (target === null) return;
      if (chats.length > 1 && windowInUse() === null) onSeveral();
      goToActive();
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one message to several models starts its chats outside React, and they open here
  useEffect(() => onPaneDraftStarted((...chats) => showStarted(...chats)), []);

  /** The address, after something moved or closed the chat in use. */
  const followActive = (before: string | null) => {
    const after = activeId();
    if (after === before && after !== null) return;
    // Without a chat in the address there is nothing to stay open after.
    staysOpen.current = after === null && key !== null;
    goToActive();
  };

  const showMain = (replace: boolean) => {
    const active = activeTarget();
    // Nothing follows an address that stays the same.
    if (active === null || targetKey(active) === key) setChatOpen(true);
    else goToActive(replace);
  };

  return {
    of: (windowId: GalaxyWindowId) => ({
      open: (next: ThreadRouteTarget, place: GalaxyPanePlace) => {
        galaxyPanes.open(next, place, windowId);
        reveal(windowInUse(), windowId);
        goTo(next);
      },
      openIn: (next: ThreadRouteTarget, id: string) => {
        galaxyPanes.openIn(next, id);
        reveal(windowInUse(), windowId);
        goTo(next);
      },
      openBeside: (next: ThreadRouteTarget, id: string | null) => {
        galaxyPanes.openBeside(next, id, windowId);
        reveal(windowInUse(), windowId);
        goTo(next);
      },
      /** Moves an open chat here, from this window or another one. */
      move: (id: string, move: GalaxyPaneMove, onto: string | null) => {
        galaxyPanes.move(id, windowId, move, onto);
        reveal(windowInUse());
        if (windowInUse() === null) showMain(true);
        else goToActive();
      },
      activate: (id: string) => {
        if (activeId() === id && target !== null) return;
        galaxyPanes.activate(id);
        goToActive();
      },
      close: (id: string) => {
        const before = activeId();
        galaxyPanes.close(id);
        followActive(before);
      },
      setFull: (id: string | null) => {
        const before = activeId();
        if (id === null) galaxyPanes.showOthers(windowId);
        else galaxyPanes.setFull(id);
        if (activeId() !== before) goToActive();
      },
      promote: (id: string, draftId: DraftId, threadRef: ScopedThreadRef) => {
        galaxyPanes.promote(draftId, threadRef);
        if (activeId() === id) goToActive();
      },
    }),
    goToActive,
    /** Follows a layout, which can leave no chat in use. */
    arrived: () => followActive(null),
    /** Shows the main chats from the board. */
    show: () => {
      galaxyPanes.use(null);
      showMain(false);
    },
    /** Goes back to the board alone. */
    hide: () => {
      // The address can name a chat of another window, which stays open.
      if (target === null || windowInUse() !== null) setChatOpen(false);
      else goTo(null);
    },
  };
}
