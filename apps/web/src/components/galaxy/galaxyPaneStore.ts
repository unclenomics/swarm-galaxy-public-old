import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { create } from "zustand";

import { useClosedViewStore } from "../../closedViewStore";
import { type DraftId, discardUnusedDraft } from "../../composerDraftStore";
import { randomUUID } from "../../lib/utils";
import { setPaneDrafts } from "../../paneDrafts";
import type { ThreadRouteTarget } from "../../threadRoutes";
import { readOldOpenChat } from "./galaxyOldChat";
import type { PaneShares } from "./galaxyPaneGrid";
import {
  activatePane,
  fillPanes,
  type GalaxyPaneGroup,
  type GalaxyPaneLayout,
  type GalaxyPanePlace,
  openPane,
  openStarted,
  setPaneLayout,
  targetKey,
} from "./galaxyPaneGroup";
import { readStoredPanes, writeStoredPanes } from "./galaxyPaneStorage";
import {
  activateAnywhere,
  addWindow,
  changeGroup,
  closePane,
  closeWindow,
  EMPTY_PANES,
  ensureScreenWindow,
  everyPane,
  foldWindows,
  type GalaxyChatWindow,
  type GalaxyPaneMove,
  type GalaxyPaneState,
  type GalaxyWindowId,
  groupOf,
  movePane,
  openAnywhere,
  openBesideAnywhere,
  openInAnywhere,
  unfoldWindows,
  windowOfPane,
} from "./galaxyPaneWindows";

const STORAGE_KEY = "swarm-galaxy:panes:v1";

function initialState(): GalaxyPaneState {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored !== null) return readStoredPanes(stored);
    const threadRef = readOldOpenChat();
    return threadRef === null
      ? EMPTY_PANES
      : openPane(EMPTY_PANES, { kind: "server", threadRef }, "here");
  } catch {
    return EMPTY_PANES;
  }
}

/** The chats open in Swarm Galaxy. The page address names the active one. */
export const useGalaxyPaneStore = create<GalaxyPaneState>(initialState);

const draftIdsOf = (state: GalaxyPaneState) =>
  everyPane(state).flatMap(({ target }) => (target.kind === "draft" ? [target.draftId] : []));

setPaneDrafts(draftIdsOf(useGalaxyPaneStore.getState()));

useGalaxyPaneStore.subscribe((state, previous) => {
  if (state.panes === previous.panes && state.windows === previous.windows) return;
  const drafts = draftIdsOf(state);
  setPaneDrafts(drafts);
  for (const draftId of draftIdsOf(previous)) {
    if (!drafts.includes(draftId)) discardUnusedDraft(draftId);
  }
});

let saveTimer: number | null = null;

function save(): void {
  saveTimer = null;
  try {
    localStorage.setItem(STORAGE_KEY, writeStoredPanes(useGalaxyPaneStore.getState()));
    // Chromium can hold a write in memory for a minute, and the app can be restarted before that.
    void window.desktopBridge?.flushLocalStorage?.().catch(() => undefined);
  } catch {
    // Without storage the panes last until the page closes.
  }
}

/** Long enough for the app to be gone, when what looked like a closed window was the app quitting. */
const QUIT_MS = 2_000;

useGalaxyPaneStore.subscribe((state, previous) => {
  if (
    saveTimer !== null ||
    (state.panes === previous.panes &&
      state.layout === previous.layout &&
      state.activeId === previous.activeId &&
      state.listWidth === previous.listWidth &&
      state.shares === previous.shares &&
      state.windows === previous.windows &&
      state.inUse === previous.inUse)
  ) {
    return;
  }
  save();
});

/**
 * A window closes in the same way when the user closes it and when the app quits. Only the first
 * one lives on to write down that the window is gone.
 */
export function saveUnlessQuitting(): void {
  if (saveTimer !== null) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(save, QUIT_MS);
}

/** The chats of one window. */
export function useGalaxyPaneGroup<T>(
  windowId: GalaxyWindowId,
  select: (group: GalaxyPaneGroup) => T,
): T {
  return useGalaxyPaneStore((state) => select(groupOf(state, windowId)));
}

const lastClosedView = () => useClosedViewStore.getState().entries.at(-1)?.id ?? null;
const { setState, getState } = useGalaxyPaneStore;

export const galaxyPanes = {
  /** Opens a chat in the window that is in use, unless another one is named. */
  open: (target: ThreadRouteTarget, place: GalaxyPanePlace, windowId?: GalaxyWindowId) =>
    setState((state) =>
      openAnywhere(state, target, place, windowId === undefined ? state.inUse : windowId),
    ),
  openIn: (target: ThreadRouteTarget, id: string) =>
    setState((state) => openInAnywhere(state, target, id)),
  openBeside: (target: ThreadRouteTarget, id: string | null, windowId: GalaxyWindowId) =>
    setState((state) => openBesideAnywhere(state, target, id, windowId)),
  move: (id: string, to: GalaxyWindowId, move: GalaxyPaneMove, onto: string | null) =>
    setState((state) => movePane(state, id, to, move, onto)),
  activate: (id: string) => setState((state) => activateAnywhere(state, id)),
  setListWidth: (windowId: GalaxyWindowId, listWidth: number) =>
    setState((state) => changeGroup(state, windowId, (group) => ({ ...group, listWidth }))),
  use: (windowId: GalaxyWindowId) => setState({ inUse: windowId }),
  close: (id: string) => setState((state) => closePane(state, id, lastClosedView())),
  /** Takes the chat that was closed last, unless a side panel tab was closed after it. */
  takeClosed: (): ThreadRouteTarget | null => {
    const { closed } = getState();
    const last = closed.at(-1);
    if (last === undefined) return null;
    const { entries } = useClosedViewStore.getState();
    const newerView =
      entries.at(-1)?.id !== last.afterViewId &&
      (last.afterViewId === null
        ? entries.length > 0
        : entries.some((entry) => entry.id === last.afterViewId));
    if (newerView) return null;
    setState({ closed: closed.slice(0, -1) });
    return last.target;
  },
  setLayout: (
    windowId: GalaxyWindowId,
    layout: GalaxyPaneLayout,
    candidates: ReadonlyArray<ScopedThreadRef>,
  ) =>
    setState((state) => {
      const elsewhere = new Set(
        everyPane(state)
          .filter((pane) => windowOfPane(state, pane.id) !== windowId)
          .map((pane) => targetKey(pane.target)),
      );
      const free = candidates.filter((threadRef) => !elsewhere.has(scopedThreadKey(threadRef)));
      return changeGroup(state, windowId, (group) => setPaneLayout(group, layout, free));
    }),
  /** Shows exactly these chats in a window. */
  fill: (windowId: GalaxyWindowId, threadRefs: ReadonlyArray<ScopedThreadRef>) =>
    setState((state) => ({
      ...changeGroup(state, windowId, (group) => fillPanes(group, threadRefs)),
      inUse: windowId,
    })),
  /** Shows a layout in place of everything that is open. */
  replace: (next: GalaxyPaneState) => setState(next, true),
  setFull: (id: string) =>
    setState((state) =>
      activateAnywhere(
        changeGroup(state, windowOfPane(state, id) ?? null, (group) =>
          activatePane({ ...group, fullId: id }, id),
        ),
        id,
      ),
    ),
  showOthers: (windowId: GalaxyWindowId) =>
    setState((state) => changeGroup(state, windowId, (group) => ({ ...group, fullId: null }))),
  setShares: (windowId: GalaxyWindowId, shape: string, shares: PaneShares) =>
    setState((state) =>
      changeGroup(state, windowId, (group) => ({
        ...group,
        shares: { ...group.shares, [shape]: shares },
      })),
    ),
  openStarted: (draftId: DraftId, started: ReadonlyArray<ScopedThreadRef>, keepDraft: boolean) =>
    setState((state) => {
      const pane = everyPane(state).find(
        ({ target }) => target.kind === "draft" && target.draftId === draftId,
      );
      return pane === undefined
        ? state
        : changeGroup(state, windowOfPane(state, pane.id) ?? null, (group) =>
            openStarted(group, draftId, started, keepDraft),
          );
    }),
  /** A sent draft is its thread from now on, in the same pane. */
  promote: (draftId: DraftId, threadRef: ScopedThreadRef) =>
    setState((state) => {
      const key = scopedThreadKey(threadRef);
      const panes = everyPane(state);
      if (panes.some((pane) => targetKey(pane.target) === key)) return state;
      const pane = panes.find(
        ({ target }) => target.kind === "draft" && target.draftId === draftId,
      );
      if (pane === undefined) return state;
      return changeGroup(state, windowOfPane(state, pane.id) ?? null, (group) => ({
        ...group,
        panes: group.panes.map((entry) =>
          entry === pane ? { ...pane, target: { kind: "server" as const, threadRef } } : entry,
        ),
      }));
    }),
  /** Opens another Chat window. The chat of the pane, if one is given, moves there. */
  addWindow: (onOneMonitor: boolean, paneId?: string) => {
    const id = randomUUID();
    setState((state) => {
      const next = addWindow(state, id, onOneMonitor);
      return paneId === undefined ? next : movePane(next, paneId, id, "beside", null);
    });
  },
  closeWindow: (id: string) => setState((state) => closeWindow(state, id, lastClosedView())),
  ensureScreenWindow: (id: string) => setState((state) => ensureScreenWindow(state, id)),
  foldWindows: (which: (entry: GalaxyChatWindow) => boolean) =>
    setState((state) => foldWindows(state, which)),
  unfoldWindows: (which?: (entry: GalaxyChatWindow) => boolean) =>
    setState((state) => unfoldWindows(state, which)),
};
