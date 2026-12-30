import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { DraftId } from "../../composerDraftStore";
import { GALAXY_PANE_LIMIT, PaneShares } from "./galaxyPaneGrid";
import { GALAXY_PANE_LAYOUTS, type GalaxyPane, type GalaxyPaneGroup } from "./galaxyPaneGroup";
import {
  EMPTY_GROUP,
  EMPTY_PANES,
  type GalaxyChatWindow,
  type GalaxyPaneState,
} from "./galaxyPaneWindows";

// What this version cannot read drops only its own part, so the chats that were open still come
// back. Versions before Chat windows read and write `panes`, `layout` and `activeId` alone.
const optional = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(schema.pipe(Schema.catchDecoding(() => Effect.succeedNone)));

const StoredGroup = Schema.Struct({
  panes: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      thread: Schema.String,
      home: Schema.optionalKey(Schema.String),
    }),
  ),
  /** Chats that were not sent yet, each with its place among the others. */
  drafts: optional(
    Schema.Array(Schema.Struct({ id: Schema.String, draft: Schema.String, at: Schema.Int })),
  ),
  layout: Schema.Literals(GALAXY_PANE_LAYOUTS),
  activeId: Schema.NullOr(Schema.String),
  listWidth: optional(Schema.Finite),
  shares: optional(Schema.Record(Schema.String, PaneShares)),
});

const StoredWindow = Schema.Struct({
  ...StoredGroup.fields,
  id: Schema.String.check(Schema.isPattern(/^[\w-]{1,64}$/)),
  folded: optional(Schema.Boolean),
  onOneMonitor: optional(Schema.Boolean),
});

/** The open chats of every window, as they are kept for the next start and in a saved layout. */
export const StoredPanes = Schema.Struct({
  ...StoredGroup.fields,
  windows: optional(Schema.Array(StoredWindow)),
  inUse: optional(Schema.NullOr(Schema.String)),
});
export type StoredPanes = typeof StoredPanes.Type;

function storeGroup(group: GalaxyPaneGroup): typeof StoredGroup.Type {
  const { layout, activeId, shares } = group;
  const drafts = group.panes.flatMap(({ id, target }, at) =>
    target.kind === "draft" ? [{ id, draft: target.draftId, at }] : [],
  );
  return {
    panes: group.panes.flatMap(({ id, target, home }) =>
      target.kind === "server"
        ? [
            {
              id,
              thread: scopedThreadKey(target.threadRef),
              ...(home === undefined ? {} : { home }),
            },
          ]
        : [],
    ),
    layout,
    activeId,
    ...(group.listWidth === undefined ? {} : { listWidth: group.listWidth }),
    ...(drafts.length === 0 ? {} : { drafts }),
    ...(Object.keys(shares).length === 0 ? {} : { shares }),
  };
}

export function storePanes(state: GalaxyPaneState): StoredPanes {
  return {
    ...storeGroup(state),
    ...(state.windows.length === 0
      ? {}
      : {
          windows: state.windows.map((entry) => ({
            ...storeGroup(entry),
            id: entry.id,
            folded: entry.folded,
            onOneMonitor: entry.onOneMonitor,
          })),
        }),
    ...(state.inUse === null ? {} : { inUse: state.inUse }),
  };
}

function restoreGroup(stored: typeof StoredGroup.Type, taken: Set<string>): GalaxyPaneGroup {
  const rows: GalaxyPane[] = stored.panes.flatMap(({ id, thread, home }) => {
    const threadRef = parseScopedThreadKey(thread);
    if (threadRef === null) return [];
    return [{ id, target: { kind: "server", threadRef }, ...(home === undefined ? {} : { home }) }];
  });
  for (const { id, draft, at } of stored.drafts ?? []) {
    rows.splice(at, 0, { id, target: { kind: "draft", draftId: DraftId.make(draft) } });
  }
  let own = 0;
  const panes = rows.filter(({ id, home }) => {
    if (taken.has(id) || (home === undefined && own >= GALAXY_PANE_LIMIT)) return false;
    taken.add(id);
    if (home === undefined) own += 1;
    return true;
  });
  const activeId = panes.some((pane) => pane.id === stored.activeId)
    ? stored.activeId
    : (panes[0]?.id ?? null);
  return {
    ...EMPTY_GROUP,
    panes,
    layout: stored.layout,
    activeId,
    used: panes.map((pane) => pane.id).filter((id) => id !== activeId),
    ...(stored.listWidth === undefined ? {} : { listWidth: stored.listWidth }),
    shares: stored.shares ?? {},
  };
}

export function restorePanes(stored: StoredPanes): GalaxyPaneState {
  const taken = new Set<string>();
  const main = restoreGroup(stored, taken);
  const windows = new Map<string, GalaxyChatWindow>();
  for (const entry of stored.windows ?? []) {
    if (windows.has(entry.id)) continue;
    windows.set(entry.id, {
      ...restoreGroup(entry, taken),
      id: entry.id,
      folded: entry.folded === true,
      onOneMonitor: entry.onOneMonitor === true,
    });
  }
  return {
    ...EMPTY_PANES,
    ...main,
    // A chat whose window is not known any more stays where it is.
    panes: main.panes.map(({ home, ...pane }) =>
      home !== undefined && windows.has(home) ? { ...pane, home } : pane,
    ),
    windows: [...windows.values()],
    inUse: stored.inUse != null && windows.has(stored.inUse) ? stored.inUse : null,
  };
}

const StoredPanesText = Schema.fromJsonString(StoredPanes);
const decodeStoredPanes = Schema.decodeUnknownSync(StoredPanesText);
const encodeStoredPanes = Schema.encodeSync(StoredPanesText);

export const writeStoredPanes = (state: GalaxyPaneState): string =>
  encodeStoredPanes(storePanes(state));

export function readStoredPanes(stored: string | null): GalaxyPaneState {
  if (stored === null) return EMPTY_PANES;
  try {
    return restorePanes(decodeStoredPanes(stored));
  } catch {
    return EMPTY_PANES;
  }
}
