import type { GalaxyChatView } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { create } from "zustand";

import { randomUUID } from "../../lib/utils";
import type { GalaxyFill } from "./galaxyLayoutFill";
import { type GalaxyPaneGroup, removePane, targetKey } from "./galaxyPaneGroup";
import { restorePanes, StoredPanes, storePanes } from "./galaxyPaneStorage";
import {
  everyPane,
  type GalaxyPaneState,
  type GalaxyWindowId,
  unfoldWindows,
} from "./galaxyPaneWindows";

const STORAGE_KEY = "swarm-galaxy:layouts:v1";
/** The id of what was open before a layout was. */
export const LAYOUT_BEFORE = "before";

const SavedLayout = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[\w-]{1,40}$/)),
  name: Schema.String,
  /** Its windows are numbered. They get the ids of the windows that are open when it is used. */
  panes: StoredPanes,
  /** The main chats covered the board. */
  covers: Schema.Boolean,
  /** Whether the main chats had their own window, with one monitor or with more. */
  chatWindow: Schema.Struct({
    one: Schema.optionalKey(Schema.Boolean),
    more: Schema.optionalKey(Schema.Boolean),
  }),
});
export type SavedLayout = typeof SavedLayout.Type;

/** What a menu asks of the page, which has the windows. */
export type LayoutRequest =
  | { readonly do: "open"; readonly id: string }
  | { readonly do: "save"; readonly name: string }
  | {
      readonly do: "fill";
      readonly fill: GalaxyFill;
      /** Left out for the window in use. */
      readonly windowId?: GalaxyWindowId;
    };

interface GalaxyLayouts {
  readonly layouts: ReadonlyArray<SavedLayout>;
  readonly before: SavedLayout | null;
  readonly asked: LayoutRequest | null;
  /** The page that does what is asked is there. */
  readonly ready: boolean;
}

// A layout this version cannot read is left out, and the others are kept.
const Readable = Schema.Array(
  Schema.NullOr(SavedLayout).pipe(Schema.catchDecoding(() => Effect.succeedSome(null))),
);
const StoredLayouts = Schema.fromJsonString(
  Schema.Struct({ layouts: Readable, before: Schema.optionalKey(Readable) }),
);
const decodeLayouts = Schema.decodeUnknownSync(StoredLayouts);
const encodeLayouts = Schema.encodeSync(StoredLayouts);

export function readLayouts(stored: string | null): Pick<GalaxyLayouts, "layouts" | "before"> {
  try {
    if (stored === null) return { layouts: [], before: null };
    const { layouts, before } = decodeLayouts(stored);
    return { layouts: layouts.filter((layout) => layout !== null), before: before?.[0] ?? null };
  } catch {
    return { layouts: [], before: null };
  }
}

export const writeLayouts = ({ layouts, before }: Pick<GalaxyLayouts, "layouts" | "before">) =>
  encodeLayouts({ layouts, ...(before === null ? {} : { before: [before] }) });

function storedLayouts() {
  try {
    return readLayouts(localStorage.getItem(STORAGE_KEY));
  } catch {
    return readLayouts(null);
  }
}

export const useGalaxyLayouts = create<GalaxyLayouts>(() => ({
  ...storedLayouts(),
  asked: null,
  ready: false,
}));

useGalaxyLayouts.subscribe((state, previous) => {
  if (state.layouts === previous.layouts && state.before === previous.before) return;
  try {
    localStorage.setItem(STORAGE_KEY, writeLayouts(state));
    void window.desktopBridge?.flushLocalStorage?.().catch(() => undefined);
  } catch {
    // Without storage the layouts last until the page closes.
  }
});

const sameName = (a: string, b: string) =>
  a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

export const findLayout = (layouts: ReadonlyArray<SavedLayout>, name: string) =>
  layouts.find((layout) => sameName(layout.name, name));

export const galaxyLayouts = {
  ask: (asked: LayoutRequest) => useGalaxyLayouts.setState({ asked }),
  setReady: (ready: boolean) => useGalaxyLayouts.setState({ ready }),
  answered: () => useGalaxyLayouts.setState({ asked: null }),
  /** Keeps a layout. It takes the place of the one with the same id. */
  keep: (layout: SavedLayout) =>
    useGalaxyLayouts.setState(({ layouts }) => {
      const index = layouts.findIndex((entry) => entry.id === layout.id);
      return { layouts: index === -1 ? [...layouts, layout] : layouts.with(index, layout) };
    }),
  setBefore: (before: SavedLayout) => useGalaxyLayouts.setState({ before }),
  remove: (id: string) =>
    useGalaxyLayouts.setState(({ layouts }) => ({
      layouts: layouts.filter((layout) => layout.id !== id),
    })),
};

export interface TakenLayout {
  readonly layout: SavedLayout;
  /** The open windows, in the order of the layout. */
  readonly windowIds: ReadonlyArray<string>;
}

/** Describes what is open now. A chat that was not sent yet only fits `before`, as it is soon gone. */
export function takeLayout(
  state: GalaxyPaneState,
  layout: Omit<SavedLayout, "panes">,
): TakenLayout {
  const withoutDrafts = <G extends GalaxyPaneGroup>(group: G): G =>
    layout.id === LAYOUT_BEFORE
      ? group
      : group.panes
          .filter(({ target }) => target.kind === "draft")
          .reduce((next, pane) => removePane(next, pane.id), group);
  // Chats that wait for a monitor are saved where they belong.
  const whole = withoutDrafts(unfoldWindows(state));
  const windows = whole.windows.map(withoutDrafts).filter((entry) => entry.panes.length > 0);
  const inUse = windows.findIndex((entry) => entry.id === whole.inUse);
  return {
    layout: {
      ...layout,
      panes: storePanes({
        ...whole,
        windows: windows.map((entry, index) => ({ ...entry, id: String(index) })),
        inUse: inUse === -1 ? null : String(inUse),
      }),
    },
    windowIds: windows.map((entry) => entry.id),
  };
}

export interface ArrangedLayout {
  readonly state: GalaxyPaneState;
  /** The window for each one of the layout. */
  readonly windowIds: ReadonlyArray<string>;
}

/** The chats of a layout, in the windows and panes that are open already as far as there are any. */
export function arrangeLayout(layout: SavedLayout, current: GalaxyPaneState): ArrangedLayout {
  const open = new Map(everyPane(current).map((pane) => [targetKey(pane.target), pane.id]));
  const shown = new Set<string>();
  const restored = restorePanes(layout.panes);
  const own = <G extends GalaxyPaneGroup>(group: G): G => {
    const ids = new Map<string, string>();
    const panes = group.panes.flatMap((pane) => {
      const key = targetKey(pane.target);
      if (shown.has(key)) return [];
      shown.add(key);
      const id = open.get(key) ?? randomUUID();
      ids.set(pane.id, id);
      return [{ ...pane, id }];
    });
    const now = (id: string) => ids.get(id) ?? [];
    return {
      ...group,
      panes,
      activeId: [group.activeId ?? ""].flatMap(now)[0] ?? panes[0]?.id ?? null,
      used: group.used.flatMap(now),
    };
  };
  const main = own(restored);
  const windowIds = restored.windows.map((_, index) => current.windows[index]?.id ?? randomUUID());
  const inUse = restored.windows.findIndex((entry) => entry.id === restored.inUse);
  return {
    state: {
      ...main,
      closed: current.closed,
      windows: restored.windows.map((entry, index) => ({ ...own(entry), id: windowIds[index]! })),
      inUse: windowIds[inUse] ?? null,
    },
    windowIds,
  };
}

type PlacementCopy = readonly [from: GalaxyChatView, to: GalaxyChatView];
const placeOf = (layoutId: string, window: string | number): GalaxyChatView =>
  `chat:${layoutId}-${window}`;

/** Where the open windows are, kept for a layout. */
export const keepPlaces = ({ layout, windowIds }: TakenLayout): ReadonlyArray<PlacementCopy> => [
  ["chat", placeOf(layout.id, "main")],
  ...windowIds.map((id, index): PlacementCopy => [`chat:${id}`, placeOf(layout.id, index)]),
];

/** The places a layout had, for the windows that show it now. */
export const placesFrom = (
  layoutId: string,
  windowIds: ReadonlyArray<string>,
): ReadonlyArray<PlacementCopy> => [
  [placeOf(layoutId, "main"), "chat"],
  ...windowIds.map((id, index): PlacementCopy => [placeOf(layoutId, index), `chat:${id}`]),
];
