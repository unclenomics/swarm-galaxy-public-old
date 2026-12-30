import type { ThreadRouteTarget } from "../../threadRoutes";
import { GALAXY_PANE_LIMIT } from "./galaxyPaneGrid";
import {
  activatePane,
  type GalaxyPane,
  type GalaxyPaneGroup,
  type GalaxyPanePlace,
  openInPane,
  openPane,
  paneShowing,
  placePane,
  removePane,
  swapPanes,
} from "./galaxyPaneGroup";

/** A Chat window next to the main one, with chats and a layout of its own. */
export interface GalaxyChatWindow extends GalaxyPaneGroup {
  readonly id: string;
  /** Its monitor is gone. Its chats wait among the main ones, marked with where they belong. */
  readonly folded: boolean;
  /** Independent of physical screens, so it stays open on one monitor. */
  readonly onOneMonitor: boolean;
}

/** Null is the main chat workspace: beside the board, over it, or in the first Chat window. */
export type GalaxyWindowId = string | null;

export interface ClosedPane {
  readonly target: ThreadRouteTarget;
  /** The side panel tab closed last before this chat, which comes back after it. */
  readonly afterViewId: string | null;
}

/** The main chats, and those of every other Chat window. A chat is open in one place. */
export interface GalaxyPaneState extends GalaxyPaneGroup {
  /** Closed chats, newest last, for "bring back the chat you closed". */
  readonly closed: ReadonlyArray<ClosedPane>;
  readonly windows: ReadonlyArray<GalaxyChatWindow>;
  /** The window with the chat in use. */
  readonly inUse: GalaxyWindowId;
}

const CLOSED_LIMIT = 10;

export const EMPTY_GROUP: GalaxyPaneGroup = {
  panes: [],
  layout: 1,
  activeId: null,
  fullId: null,
  used: [],
  shares: {},
};

export const EMPTY_PANES: GalaxyPaneState = {
  ...EMPTY_GROUP,
  closed: [],
  windows: [],
  inUse: null,
};

/** The chats of a window. None for one that was just closed. */
export function groupOf(state: GalaxyPaneState, windowId: GalaxyWindowId): GalaxyPaneGroup {
  if (windowId === null) return state;
  return state.windows.find((entry) => entry.id === windowId) ?? EMPTY_GROUP;
}

/** The window itself, or the main one when it is gone. */
const knownWindow = (state: GalaxyPaneState, windowId: GalaxyWindowId): GalaxyWindowId =>
  state.windows.some((entry) => entry.id === windowId && !entry.folded) ? windowId : null;

export function activePaneOf(state: GalaxyPaneState): GalaxyPane | null {
  const group = groupOf(state, state.inUse);
  return group.panes.find((pane) => pane.id === group.activeId) ?? null;
}

export const everyPane = (state: GalaxyPaneState): ReadonlyArray<GalaxyPane> =>
  state.windows.length === 0
    ? state.panes
    : [...state.panes, ...state.windows.flatMap((entry) => entry.panes)];

/** The window a pane is in, or undefined when it is not open. */
export function windowOfPane(state: GalaxyPaneState, id: string): GalaxyWindowId | undefined {
  if (state.panes.some((pane) => pane.id === id)) return null;
  return state.windows.find((entry) => entry.panes.some((pane) => pane.id === id))?.id;
}

function findOpen(state: GalaxyPaneState, target: ThreadRouteTarget) {
  for (const windowId of [null, ...state.windows.map((entry) => entry.id)]) {
    const pane = paneShowing(groupOf(state, windowId), target);
    if (pane) return { windowId, pane };
  }
  return null;
}

/** Changes the chats of one window. */
export function changeGroup(
  state: GalaxyPaneState,
  windowId: GalaxyWindowId,
  change: <G extends GalaxyPaneGroup>(group: G) => G,
): GalaxyPaneState {
  const index = state.windows.findIndex((entry) => entry.id === windowId);
  if (windowId === null) return change(state);
  if (index === -1) return state;
  const before = state.windows[index]!;
  const after = change(before);
  return after === before ? state : { ...state, windows: state.windows.with(index, after) };
}

const use = (state: GalaxyPaneState, windowId: GalaxyWindowId): GalaxyPaneState =>
  state.inUse === windowId ? state : { ...state, inUse: windowId };

export function activateAnywhere(state: GalaxyPaneState, id: string): GalaxyPaneState {
  const windowId = windowOfPane(state, id);
  if (windowId === undefined) return state;
  return use(
    changeGroup(state, windowId, (group) => activatePane(group, id)),
    windowId,
  );
}

/** Shows a chat in a window. One that is open in any window is only brought to the front there. */
export function openAnywhere(
  state: GalaxyPaneState,
  target: ThreadRouteTarget,
  place: GalaxyPanePlace,
  windowId: GalaxyWindowId,
): GalaxyPaneState {
  const open = findOpen(state, target);
  if (open) return activateAnywhere(state, open.pane.id);
  const to = knownWindow(state, windowId);
  return use(
    changeGroup(state, to, (group) => openPane(group, target, place)),
    to,
  );
}

/** What happens to the chat a pane is moved onto. */
export type GalaxyPaneMove = "here" | "beside" | "swap";

/** Moves a chat to another place, in its own window or in another one. `onto` is null for a window without chats. */
export function movePane(
  state: GalaxyPaneState,
  id: string,
  to: GalaxyWindowId,
  move: GalaxyPaneMove,
  onto: string | null,
): GalaxyPaneState {
  const from = windowOfPane(state, id);
  if (from === undefined || (to !== null && !state.windows.some((entry) => entry.id === to))) {
    return state;
  }
  if (from === to) {
    if (onto === null) return activateAnywhere(state, id);
    return changeGroup(state, to, (group) => swapPanes(activatePane(group, id), id, onto));
  }
  const { home: _home, ...pane } = groupOf(state, from).panes.find((entry) => entry.id === id)!;
  const other = groupOf(state, to).panes.find((entry) => entry.id === onto);
  if (move === "swap" && other !== undefined) {
    const { home: _otherHome, ...otherPane } = other;
    const without = changeGroup(state, from, (group) => replacePane(group, id, otherPane));
    return use(
      changeGroup(without, to, (group) =>
        activatePane(replacePane(group, other.id, pane), pane.id),
      ),
      to,
    );
  }
  const without = changeGroup(state, from, (group) => removePane(group, id));
  return use(
    changeGroup(without, to, (group) =>
      placePane(
        other === undefined ? group : { ...group, activeId: other.id },
        pane,
        move === "here" ? "here" : "beside",
      ),
    ),
    to,
  );
}

function replacePane<G extends GalaxyPaneGroup>(group: G, id: string, next: GalaxyPane): G {
  const rename = (entry: string) => (entry === id ? next.id : entry);
  return {
    ...group,
    panes: group.panes.map((pane) => (pane.id === id ? next : pane)),
    activeId: group.activeId === null ? null : rename(group.activeId),
    fullId: group.fullId === null ? null : rename(group.fullId),
    used: group.used.map(rename),
  };
}

/** Puts a chat into the place of another pane. One that is open in another window moves here. */
export function openInAnywhere(
  state: GalaxyPaneState,
  target: ThreadRouteTarget,
  id: string,
): GalaxyPaneState {
  const windowId = windowOfPane(state, id) ?? null;
  const open = findOpen(state, target);
  if (open && open.windowId !== windowId)
    return movePane(state, open.pane.id, windowId, "here", id);
  return use(
    changeGroup(state, windowId, (group) => openInPane(group, target, id)),
    windowId,
  );
}

/** Puts a chat next to another pane. One that is open in another window moves here. */
export function openBesideAnywhere(
  state: GalaxyPaneState,
  target: ThreadRouteTarget,
  id: string | null,
  windowId: GalaxyWindowId,
): GalaxyPaneState {
  const open = findOpen(state, target);
  if (open && open.windowId !== windowId) {
    return movePane(state, open.pane.id, windowId, "beside", id);
  }
  const at = id === null ? state : changeGroup(state, windowId, (group) => activatePane(group, id));
  return openAnywhere(at, target, "beside", windowId);
}

const addClosed = (
  state: GalaxyPaneState,
  panes: ReadonlyArray<GalaxyPane>,
  afterViewId: string | null,
): GalaxyPaneState => {
  const chats = panes.filter((pane) => pane.target.kind === "server");
  if (chats.length === 0) return state;
  const closed = chats.map(({ target }) => ({ target, afterViewId }));
  return { ...state, closed: [...state.closed, ...closed].slice(-CLOSED_LIMIT) };
};

export function closePane(
  state: GalaxyPaneState,
  id: string,
  afterViewId: string | null = null,
): GalaxyPaneState {
  const windowId = windowOfPane(state, id);
  if (windowId === undefined) return state;
  const pane = groupOf(state, windowId).panes.find((entry) => entry.id === id)!;
  return addClosed(
    changeGroup(state, windowId, (group) => removePane(group, id)),
    [pane],
    afterViewId,
  );
}

export function addWindow(
  state: GalaxyPaneState,
  id: string,
  onOneMonitor: boolean,
): GalaxyPaneState {
  return {
    ...state,
    windows: [...state.windows, { ...EMPTY_GROUP, id, folded: false, onOneMonitor }],
    inUse: id,
  };
}

/** Lets chats of a window that goes away wait among the main ones. The one in use stays in use. */
function takeIn(
  state: GalaxyPaneState,
  entry: GalaxyChatWindow,
  panes: ReadonlyArray<GalaxyPane>,
): GalaxyPaneState {
  const ids = new Set(panes.map((pane) => pane.id));
  const next: GalaxyPaneState = {
    ...state,
    panes: [...state.panes, ...panes],
    used: [...entry.used.filter((id) => ids.has(id)), ...state.used],
    activeId: state.activeId ?? panes[0]?.id ?? null,
    inUse: state.inUse === entry.id ? null : state.inUse,
  };
  const inUse = state.inUse === entry.id && entry.activeId !== null && ids.has(entry.activeId);
  return inUse ? activatePane(next, entry.activeId) : next;
}

/** Closes a Chat window. Its chats wait among the main ones, as many as there is a place for. */
export function closeWindow(
  state: GalaxyPaneState,
  id: string,
  afterViewId: string | null = null,
): GalaxyPaneState {
  const entry = state.windows.find((candidate) => candidate.id === id);
  if (entry === undefined) return state;
  // Of a window whose monitor is away, only the way back is left.
  const main = state.panes.map(({ home, ...pane }) =>
    home === undefined || home === id ? pane : { ...pane, home },
  );
  const without = {
    ...state,
    panes: main,
    windows: state.windows.filter((candidate) => candidate !== entry),
  };
  const room = Math.max(0, GALAXY_PANE_LIMIT - main.length);
  const last = [...entry.panes].sort((a, b) => entry.used.indexOf(b.id) - entry.used.indexOf(a.id));
  const kept = new Set(last.slice(0, room));
  return takeIn(
    addClosed(
      without,
      entry.panes.filter((pane) => !kept.has(pane)),
      afterViewId,
    ),
    entry,
    entry.panes.filter((pane) => kept.has(pane)),
  );
}

/** Puts the chats of windows that have no monitor among the main ones, until it is back. */
export function foldWindows(
  state: GalaxyPaneState,
  which: (entry: GalaxyChatWindow) => boolean,
): GalaxyPaneState {
  let next = state;
  for (const entry of state.windows) {
    if (entry.folded || !which(entry)) continue;
    next = takeIn(
      next,
      entry,
      entry.panes.map((pane) => ({ ...pane, home: entry.id })),
    );
    next = {
      ...next,
      windows: next.windows.map((candidate) =>
        candidate === entry ? { ...entry, panes: [], fullId: null, folded: true } : candidate,
      ),
    };
  }
  return next;
}

/** Gives every matching folded window its chats back. One whose chats were all closed is gone. */
export function unfoldWindows(
  state: GalaxyPaneState,
  which: (entry: GalaxyChatWindow) => boolean = () => true,
): GalaxyPaneState {
  let next = state;
  for (const entry of state.windows) {
    if (!entry.folded || !which(entry)) continue;
    const back = next.panes.filter((pane) => pane.home === entry.id);
    const active = back.find((pane) => pane.id === next.activeId);
    const layout = next.layout;
    for (const pane of back) next = removePane(next, pane.id);
    const ids = back.map((pane) => pane.id);
    const window: GalaxyChatWindow = {
      ...entry,
      folded: false,
      panes: back.map(({ home: _home, ...pane }) => pane),
      activeId: active?.id ?? ids.find((id) => id === entry.activeId) ?? ids[0] ?? null,
      used: [
        ...entry.used.filter((id) => ids.includes(id)),
        ...ids.filter((id) => !entry.used.includes(id)),
      ],
    };
    next = {
      ...next,
      // The main chats keep the number the user picked.
      layout,
      windows:
        back.length === 0
          ? next.windows.filter((candidate) => candidate !== entry)
          : next.windows.map((candidate) => (candidate === entry ? window : candidate)),
      inUse: active !== undefined && next.inUse === null ? entry.id : next.inUse,
    };
  }
  return next;
}

/** Ensures a screen's own chat window group exists and is unfolded, keeping it even when empty. */
export function ensureScreenWindow(state: GalaxyPaneState, id: string): GalaxyPaneState {
  const existing = state.windows.find((entry) => entry.id === id);
  if (existing && !existing.folded) return state;
  if (!existing) {
    return {
      ...state,
      windows: [...state.windows, { ...EMPTY_GROUP, id, folded: false, onOneMonitor: false }],
    };
  }
  const back = state.panes.filter((pane) => pane.home === id);
  const active = back.find((pane) => pane.id === state.activeId);
  let next = state;
  const layout = next.layout;
  for (const pane of back) next = removePane(next, pane.id);
  const ids = back.map((pane) => pane.id);
  const restored: GalaxyChatWindow = {
    ...existing,
    folded: false,
    panes: back.map(({ home: _home, ...pane }) => pane),
    activeId: active?.id ?? ids.find((entryId) => entryId === existing.activeId) ?? ids[0] ?? null,
    used: [
      ...existing.used.filter((entryId) => ids.includes(entryId)),
      ...ids.filter((entryId) => !existing.used.includes(entryId)),
    ],
  };
  return {
    ...next,
    layout,
    windows: next.windows.map((candidate) => (candidate.id === id ? restored : candidate)),
    inUse: active !== undefined && next.inUse === null ? id : next.inUse,
  };
}
