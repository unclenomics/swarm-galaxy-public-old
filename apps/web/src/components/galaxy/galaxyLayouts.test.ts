import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { DraftId } from "../../composerDraftStore";
import type { ThreadRouteTarget } from "../../threadRoutes";
import {
  arrangeLayout,
  findLayout,
  keepPlaces,
  LAYOUT_BEFORE,
  placesFrom,
  readLayouts,
  takeLayout,
  writeLayouts,
} from "./galaxyLayouts";
import { targetKey } from "./galaxyPaneGroup";
import {
  addWindow,
  EMPTY_PANES,
  everyPane,
  foldWindows,
  type GalaxyPaneState,
  type GalaxyWindowId,
  groupOf,
  openAnywhere,
} from "./galaxyPaneWindows";

const chat = (name: string): ThreadRouteTarget => ({
  kind: "server",
  threadRef: scopeThreadRef(EnvironmentId.make("env"), ThreadId.make(name)),
});
const add = (state: GalaxyPaneState, windowId: GalaxyWindowId, ...open: string[]) =>
  open.reduce((next, name) => openAnywhere(next, chat(name), "beside", windowId), state);
const names = (state: GalaxyPaneState, windowId: GalaxyWindowId) =>
  groupOf(state, windowId).panes.map(({ target }) => targetKey(target).replace("env:", ""));
const two = () => add(addWindow(add(EMPTY_PANES, null, "a", "b"), "live", false), "live", "x");
const info = { id: "l1", name: "Morning", covers: true, chatWindow: { more: true } };

describe("saved layouts", () => {
  it("reopens two full windows with separate list widths and no duplicate chats", () => {
    const first = ["a", "b", "c", "d", "e", "f"];
    const second = ["g", "h", "i", "j", "k", "l"];
    const main = add(EMPTY_PANES, null, ...first);
    const full = add(addWindow(main, "extra", true), "extra", ...second);
    const { layout } = takeLayout(
      {
        ...full,
        listWidth: 312,
        windows: full.windows.map((entry) => ({ ...entry, listWidth: 412 })),
      },
      info,
    );
    const { state, windowIds } = arrangeLayout(layout, EMPTY_PANES);
    expect(names(state, null)).toEqual(first);
    expect(names(state, windowIds[0]!)).toEqual(second);
    expect(state.listWidth).toBe(312);
    expect(state.windows[0]).toMatchObject({ listWidth: 412, onOneMonitor: true });
    const selected = openAnywhere(state, chat("a"), "beside", windowIds[0]!);
    expect(selected.inUse).toBeNull();
    expect(everyPane(selected)).toHaveLength(12);
  });

  it("puts chats back in the windows that are open, in the panes they have", () => {
    const { layout, windowIds } = takeLayout(two(), info);
    expect(windowIds).toEqual(["live"]);
    const now = add(addWindow(add(EMPTY_PANES, null, "x", "c"), "other", false), "other", "a");
    const arranged = arrangeLayout(layout, now);
    expect(arranged.windowIds).toEqual(["other"]);
    expect(names(arranged.state, null)).toEqual(["a", "b"]);
    expect(names(arranged.state, "other")).toEqual(["x"]);
    const idOf = (state: GalaxyPaneState, name: string) =>
      everyPane(state).find((pane) => targetKey(pane.target) === `env:${name}`)!.id;
    expect(idOf(arranged.state, "a")).toBe(idOf(now, "a"));
    expect(idOf(arranged.state, "x")).toBe(idOf(now, "x"));
  });

  it("saves the chats of an unplugged monitor where they belong", () => {
    const { layout } = takeLayout(
      foldWindows(two(), () => true),
      info,
    );
    const { state, windowIds } = arrangeLayout(layout, EMPTY_PANES);
    expect(names(state, null)).toEqual(["a", "b"]);
    expect(names(state, windowIds[0]!)).toEqual(["x"]);
  });

  it("keeps an unsent chat only for going back", () => {
    const draft = { kind: "draft", draftId: DraftId.make("new") } as const;
    const state = openAnywhere(two(), draft, "beside", null);
    expect(takeLayout(state, info).layout.panes.drafts).toBeUndefined();
    const before = takeLayout(state, { ...info, id: LAYOUT_BEFORE }).layout;
    expect(names(arrangeLayout(before, state).state, null)).toContain("draft:new");
  });

  it("keeps where every window was, and gives it back to the windows of now", () => {
    expect(keepPlaces(takeLayout(two(), info))).toEqual([
      ["chat", "chat:l1-main"],
      ["chat:live", "chat:l1-0"],
    ]);
    expect(placesFrom("l1", ["other"])).toEqual([
      ["chat:l1-main", "chat"],
      ["chat:l1-0", "chat:other"],
    ]);
  });

  it("finds a layout by its name, however it is written", () => {
    const { layout } = takeLayout(two(), info);
    expect(findLayout([layout], " morning ")).toBe(layout);
    expect(findLayout([layout], "evening")).toBeUndefined();
  });

  it("reads back what it wrote, without the layouts that are damaged", () => {
    const { layout } = takeLayout(two(), info);
    const written = writeLayouts({ layouts: [layout], before: layout });
    expect(readLayouts(written)).toEqual({ layouts: [layout], before: layout });
    const damaged = JSON.stringify({ layouts: [{ id: "bad" }, layout, 7], before: ["?"] });
    expect(readLayouts(damaged)).toEqual({ layouts: [layout], before: null });
    expect(readLayouts("{broken")).toEqual({ layouts: [], before: null });
    expect(readLayouts(null)).toEqual({ layouts: [], before: null });
  });
});
