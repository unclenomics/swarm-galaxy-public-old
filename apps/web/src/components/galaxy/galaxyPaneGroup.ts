import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";

import type { DraftId } from "../../composerDraftStore";
import { randomUUID } from "../../lib/utils";
import type { ThreadRouteTarget } from "../../threadRoutes";
import { GALAXY_PANE_LIMIT, type PaneShares } from "./galaxyPaneGrid";

export const GALAXY_PANE_LAYOUTS = [1, 2, 3, 4, 6] as const;
export type GalaxyPaneLayout = (typeof GALAXY_PANE_LAYOUTS)[number];
export type GalaxyPanePlace = "here" | "beside";

export interface GalaxyPane {
  /** Stays the same while a draft turns into its thread, so the open chat is not remounted. */
  readonly id: string;
  readonly target: ThreadRouteTarget;
  /** The Chat window this chat goes back to once its monitor is there again. */
  readonly home?: string;
}

/** The chats of one window. */
export interface GalaxyPaneGroup {
  /** In reading order. More than fit stay here and wait. */
  readonly panes: ReadonlyArray<GalaxyPane>;
  readonly layout: GalaxyPaneLayout;
  readonly activeId: string | null;
  /** The pane that fills the window while the others wait. */
  readonly fullId: string | null;
  /** Pane ids, the one used longest ago first. */
  readonly used: ReadonlyArray<string>;
  /** Preferred thread list width before the viewport limits it. */
  readonly listWidth?: number;
  /** Who got more room, by the shape the chats are laid out in. */
  readonly shares: Readonly<Record<string, PaneShares>>;
}

export function targetKey(target: ThreadRouteTarget): string {
  return target.kind === "server" ? scopedThreadKey(target.threadRef) : `draft:${target.draftId}`;
}

export function newPane(target: ThreadRouteTarget): GalaxyPane {
  return { id: randomUUID(), target };
}

export function paneShowing(group: GalaxyPaneGroup, target: ThreadRouteTarget) {
  const key = targetKey(target);
  return group.panes.find((pane) => targetKey(pane.target) === key);
}

export function layoutFor(count: number): GalaxyPaneLayout {
  return GALAXY_PANE_LAYOUTS.find((layout) => layout >= count) ?? GALAXY_PANE_LIMIT;
}

const touch = (used: ReadonlyArray<string>, id: string) => [
  ...used.filter((entry) => entry !== id),
  id,
];

export function activatePane<G extends GalaxyPaneGroup>(group: G, id: string): G {
  if (!group.panes.some((pane) => pane.id === id)) return group;
  const fullId = group.fullId === null ? null : id;
  if (group.activeId === id && group.fullId === fullId && group.used.at(-1) === id) return group;
  return { ...group, activeId: id, fullId, used: touch(group.used, id) };
}

/** Puts a pane that is not in the group yet in place of the active one, or beside it. */
export function placePane<G extends GalaxyPaneGroup>(
  group: G,
  pane: GalaxyPane,
  place: GalaxyPanePlace,
): G {
  const activeIndex = group.panes.findIndex((entry) => entry.id === group.activeId);
  const replace = (index: number, change: Partial<GalaxyPaneGroup>): G => {
    const previous = group.panes[index]!;
    // The place belongs to the other window, so what is in it goes there too.
    const placed = previous.home === undefined ? pane : { ...pane, home: previous.home };
    return {
      ...group,
      panes: group.panes.with(index, placed),
      activeId: pane.id,
      used: touch(
        group.used.filter((id) => id !== previous.id),
        pane.id,
      ),
      ...change,
    };
  };
  if (place === "here" && activeIndex !== -1) {
    return replace(activeIndex, { fullId: group.fullId === null ? null : pane.id });
  }
  // Chats that only wait here for their own monitor do not have to make room.
  const own = group.panes.filter((entry) => entry.home === undefined);
  if (own.length >= GALAXY_PANE_LIMIT) {
    const oldest =
      group.used.find((id) => id !== group.activeId && own.some((entry) => entry.id === id)) ??
      own[0]!.id;
    const index = group.panes.findIndex((entry) => entry.id === oldest);
    return replace(index, { fullId: null, layout: GALAXY_PANE_LIMIT });
  }
  // Chats that wait because a smaller layout was picked keep waiting.
  const shown = Math.min(group.layout, group.panes.length);
  return {
    ...group,
    panes: group.panes.toSpliced(activeIndex + 1, 0, pane),
    layout: layoutFor(Math.max(group.layout, shown + 1)),
    activeId: pane.id,
    fullId: null,
    used: touch(group.used, pane.id),
  };
}

/** Shows a chat. One that is already open is only brought to the front. */
export function openPane<G extends GalaxyPaneGroup>(
  group: G,
  target: ThreadRouteTarget,
  place: GalaxyPanePlace,
): G {
  const open = paneShowing(group, target);
  return open ? activatePane(group, open.id) : placePane(group, newPane(target), place);
}

/** Takes a chat out. The one used before it is active next. */
export function removePane<G extends GalaxyPaneGroup>(group: G, id: string): G {
  const index = group.panes.findIndex((pane) => pane.id === id);
  if (index === -1) return group;
  const panes = group.panes.toSpliced(index, 1);
  const used = group.used.filter((entry) => entry !== id);
  return {
    ...group,
    panes,
    used,
    activeId:
      group.activeId === id
        ? (used.findLast((entry) => panes.some((pane) => pane.id === entry)) ??
          panes.at(-1)?.id ??
          null)
        : group.activeId,
    fullId: group.fullId === id ? null : group.fullId,
    layout: layoutFor(Math.min(group.layout, Math.max(1, panes.length))),
  };
}

/** Picks how many chats to show. Empty places are filled from `candidates`, in order. */
export function setPaneLayout<G extends GalaxyPaneGroup>(
  group: G,
  layout: GalaxyPaneLayout,
  candidates: ReadonlyArray<ScopedThreadRef>,
): G {
  const added = candidates
    .map((threadRef): ThreadRouteTarget => ({ kind: "server", threadRef }))
    .filter((target) => paneShowing(group, target) === undefined)
    .slice(0, Math.max(0, layout - group.panes.length))
    .map(newPane);
  const panes = [...group.panes, ...added];
  return {
    ...group,
    layout,
    panes,
    fullId: null,
    activeId: group.activeId ?? panes[0]?.id ?? null,
    // Chats that were filled in were not used yet, so they make room first.
    used: [...added.map((pane) => pane.id), ...group.used],
  };
}

/** Shows exactly these chats. The ones already open keep their pane, and with it their place on screen. */
export function fillPanes<G extends GalaxyPaneGroup>(
  group: G,
  threadRefs: ReadonlyArray<ScopedThreadRef>,
): G {
  const panes = threadRefs.slice(0, GALAXY_PANE_LIMIT).map((threadRef): GalaxyPane => {
    const target: ThreadRouteTarget = { kind: "server", threadRef };
    return paneShowing(group, target) ?? newPane(target);
  });
  const ids = panes.map((pane) => pane.id);
  const activeId = ids.find((id) => id === group.activeId) ?? ids[0] ?? null;
  // Chats that only wait here for their own monitor keep waiting.
  const waiting = group.panes.filter((pane) => pane.home !== undefined && !ids.includes(pane.id));
  return {
    ...group,
    panes: [...panes, ...waiting],
    layout: layoutFor(panes.length),
    activeId,
    fullId: null,
    used: [
      ...ids.filter((id) => id !== activeId).toReversed(),
      ...(activeId === null ? [] : [activeId]),
    ],
  };
}

export function swapPanes<G extends GalaxyPaneGroup>(group: G, from: string, to: string): G {
  const a = group.panes.findIndex((pane) => pane.id === from);
  const b = group.panes.findIndex((pane) => pane.id === to);
  if (a === -1 || b === -1 || a === b) return group;
  return {
    ...group,
    panes: group.panes.with(a, group.panes[b]!).with(b, group.panes[a]!),
  };
}

/** Puts a chat into the place of another pane. */
export function openInPane<G extends GalaxyPaneGroup>(
  group: G,
  target: ThreadRouteTarget,
  id: string,
): G {
  const open = paneShowing(group, target);
  if (open) {
    const swapped = swapPanes(group, open.id, id);
    if (swapped === group) return activatePane(group, open.id);
    // A waiting chat takes the destination's visibility, leaving the other slots in place.
    const used = group.used.map((key) => (key === id ? open.id : key === open.id ? id : key));
    return activatePane({ ...swapped, used }, open.id);
  }
  if (!group.panes.some((pane) => pane.id === id)) return openPane(group, target, "beside");
  return openPane({ ...group, activeId: id }, target, "here");
}

/** Puts the chats one message started side by side, in place of the draft it was written in. */
export function openStarted<G extends GalaxyPaneGroup>(
  group: G,
  draftId: DraftId,
  started: ReadonlyArray<ScopedThreadRef>,
  keepDraft: boolean,
): G {
  const draft = group.panes.find(
    ({ target }) => target.kind === "draft" && target.draftId === draftId,
  );
  if (draft === undefined || started.length === 0) return group;
  const targets = started.map((threadRef): ThreadRouteTarget => ({ kind: "server", threadRef }));
  const wasActive = group.activeId;
  let next: G = { ...group, activeId: draft.id, fullId: null };
  for (const [index, target] of targets.entries()) {
    next = openPane(next, target, index === 0 && !keepDraft ? "here" : "beside");
  }
  const first = paneShowing(next, targets[0]!);
  // Someone who went on in another chat stays there.
  const back = wasActive === draft.id ? first?.id : wasActive;
  return back === undefined || back === null ? next : activatePane(next, back);
}

/** The chats to draw, in order: the ones used last when not all of them fit. */
export function visiblePanes(
  group: Pick<GalaxyPaneGroup, "panes" | "layout" | "fullId" | "activeId" | "used">,
  capacity: number,
): ReadonlyArray<GalaxyPane> {
  const full = group.panes.filter((pane) => pane.id === group.fullId);
  if (full.length > 0) return full;
  const { panes } = group;
  const room = Math.max(1, Math.min(group.layout, capacity));
  if (panes.length <= room) return panes;
  const rank = (pane: GalaxyPane) =>
    pane.id === group.activeId ? Infinity : group.used.indexOf(pane.id);
  const shown = new Set(
    panes
      .toSorted((a, b) => rank(b) - rank(a))
      .slice(0, room)
      .map((pane) => pane.id),
  );
  return panes.filter((pane) => shown.has(pane.id));
}
