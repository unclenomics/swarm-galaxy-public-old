import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent } from "react";

import { randomUUID } from "../../lib/utils";
import { readVisibleThreadShells } from "../../state/entities";
import { useUiStateStore } from "../../uiStateStore";
import { toastManager } from "../ui/toast";
import type { useGalaxyWindows } from "./GalaxyWindows";
import { fillChats, type GalaxyFill } from "./galaxyLayoutFill";
import {
  arrangeLayout,
  findLayout,
  galaxyLayouts,
  keepPlaces,
  LAYOUT_BEFORE,
  type LayoutRequest,
  placesFrom,
  type SavedLayout,
  takeLayout,
  type TakenLayout,
  useGalaxyLayouts,
} from "./galaxyLayouts";
import { GALAXY_PANE_LIMIT } from "./galaxyPaneGrid";
import { targetKey } from "./galaxyPaneGroup";
import { galaxyPanes, useGalaxyPaneStore } from "./galaxyPaneStore";
import { everyPane, foldWindows, type GalaxyWindowId, windowOfPane } from "./galaxyPaneWindows";
import { useTicketReader } from "./galaxyTicketReader";
import type { GalaxyView } from "./galaxyViewState";

/** The board is asked only once a sprint is, since the pass to it does not last. */
function SprintReader({
  environmentId,
  onRead,
}: {
  readonly environmentId: EnvironmentId;
  readonly onRead: (tickets: ReadonlySet<string> | null) => void;
}) {
  const { reader, failed } = useTicketReader(environmentId);
  const done = useEffectEvent(onRead);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the sprint from the board, which is another server
  useEffect(() => {
    if (failed) {
      done(null);
      return;
    }
    if (reader === null) return;
    let active = true;
    const answer = (tickets: ReadonlySet<string> | null) => {
      if (active) done(tickets);
    };
    void reader.sprint().then(answer, () => answer(null));
    return () => {
      active = false;
    };
  }, [reader, failed]);
  return null;
}

/** Does what the layout menu and the command palette ask, for the windows of this page. */
export function GalaxyLayoutRequests({
  environmentId,
  displays,
  covers,
  view,
  updateView,
  onArranged,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly displays: ReturnType<typeof useGalaxyWindows>;
  /** The main chats do not share their window with the board. */
  readonly covers: boolean;
  readonly view: GalaxyView;
  readonly updateView: (change: Partial<GalaxyView>) => void;
  /** Other chats are open now. */
  readonly onArranged: () => void;
}) {
  const gt = useGT();
  const asked = useGalaxyLayouts((state) => state.asked);
  const monitors = displays.oneMonitor ? "one" : "more";

  const take = (id: string, name: string): TakenLayout =>
    takeLayout(useGalaxyPaneStore.getState(), {
      id,
      name,
      covers,
      chatWindow: { ...view.chatWindow, [monitors]: displays.chat !== undefined },
    });
  // Without it, the windows only open where they would at first.
  const copyPlaces = async (...copies: ReadonlyArray<ReturnType<typeof keepPlaces>>) => {
    await window.desktopBridge?.copyGalaxyPlacements?.(copies.flat()).catch(() => undefined);
  };

  const open = async (layout: SavedLayout) => {
    const before = take(LAYOUT_BEFORE, "");
    const planned = arrangeLayout(layout, useGalaxyPaneStore.getState());
    await copyPlaces(keepPlaces(before), placesFrom(layout.id, planned.windowIds));
    galaxyLayouts.setBefore(before.layout);
    galaxyPanes.replace(
      foldWindows(
        planned.state,
        (entry) => !displays.hasWindows || (displays.oneMonitor && !entry.onOneMonitor),
      ),
    );
    updateView({ chatOpen: true, chatCovers: layout.covers });
    const ownWindow = layout.chatWindow[monitors];
    if (displays.hasWindows && ownWindow !== undefined) {
      if (ownWindow) void displays.popOutChat?.();
      else if (displays.chat) displays.dockChat();
    }
    onArranged();
  };

  const save = async (name: string) => {
    const id = findLayout(useGalaxyLayouts.getState().layouts, name)?.id ?? randomUUID();
    const taken = take(id, name.trim());
    await copyPlaces(keepPlaces(taken));
    galaxyLayouts.keep(taken.layout);
    toastManager.add({ type: "success", title: gt`Layout “${{ name: name.trim() }}” saved` });
  };

  const nothing = (fill: GalaxyFill) => {
    switch (fill.kind) {
      case "pinned":
        return gt`No chat is pinned.`;
      case "needs-you":
        return gt`No chat needs you.`;
      case "sprint":
        return gt`No worker of the current sprint is running.`;
      case "ticket":
        return gt`${{ ticket: fill.ticket }} has no chat.`;
    }
  };
  const fill = async (
    wanted: GalaxyFill,
    windowId: GalaxyWindowId,
    sprint?: ReadonlySet<string>,
  ) => {
    const state = useGalaxyPaneStore.getState();
    const elsewhere = new Set(
      everyPane(state)
        .filter((pane) => windowOfPane(state, pane.id) !== windowId)
        .map((pane) => targetKey(pane.target)),
    );
    const found = fillChats(wanted, {
      threads: readVisibleThreadShells(),
      lastVisitedAt: useUiStateStore.getState().threadLastVisitedAtById,
      ...(sprint === undefined ? {} : { sprint }),
    });
    const chats = found.filter(
      (threadRef) => !elsewhere.has(targetKey({ kind: "server", threadRef })),
    );
    if (chats.length === 0) {
      toastManager.add({
        type: "info",
        title:
          found.length === 0
            ? nothing(wanted)
            : gt`Those chats are already open in another window.`,
      });
      return;
    }
    const before = take(LAYOUT_BEFORE, "");
    await copyPlaces(keepPlaces(before));
    galaxyLayouts.setBefore(before.layout);
    galaxyPanes.fill(windowId, chats);
    if (windowId === null) {
      updateView({ chatOpen: true, ...(chats.length > 1 ? { chatCovers: true } : {}) });
    }
    onArranged();
    if (chats.length > GALAXY_PANE_LIMIT) {
      toastManager.add({
        type: "info",
        title: gt`${{ shown: GALAXY_PANE_LIMIT }} of ${{ count: chats.length }} chats are open`,
        description: gt`One window has room for no more.`,
      });
    }
  };
  const windowOf = (request: LayoutRequest & { readonly do: "fill" }) =>
    request.windowId === undefined ? useGalaxyPaneStore.getState().inUse : request.windowId;

  const boardFailed = () => {
    toastManager.add({ type: "error", title: gt`Could not reach the board.` });
  };
  const answer = useEffectEvent((request: LayoutRequest) => {
    if (request.do === "fill" && request.fill.kind === "sprint" && environmentId !== null) return;
    galaxyLayouts.answered();
    if (request.do === "save") {
      void save(request.name);
    } else if (request.do === "fill") {
      if (request.fill.kind === "sprint") boardFailed();
      else void fill(request.fill, windowOf(request));
    } else {
      const { layouts, before } = useGalaxyLayouts.getState();
      const layout =
        request.id === LAYOUT_BEFORE ? before : layouts.find(({ id }) => id === request.id);
      if (layout) void open(layout);
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- menus and the command palette, which can be in another window, leave a request for the page that has the windows
  useEffect(() => {
    if (asked !== null && displays.ready) answer(asked);
  }, [asked, displays.ready]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the command palette, which every page has, whether this one is there
  useEffect(() => {
    galaxyLayouts.setReady(true);
    return () => galaxyLayouts.setReady(false);
  }, []);

  if (asked?.do !== "fill" || asked.fill.kind !== "sprint" || environmentId === null) return null;
  const { fill: wanted } = asked;
  return (
    <SprintReader
      key={environmentId}
      environmentId={environmentId}
      onRead={(tickets) => {
        galaxyLayouts.answered();
        if (tickets === null) boardFailed();
        else void fill(wanted, windowOf(asked), tickets);
      }}
    />
  );
}
