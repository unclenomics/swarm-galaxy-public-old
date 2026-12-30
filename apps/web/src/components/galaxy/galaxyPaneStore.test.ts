import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { DraftId } from "../../composerDraftStore";
import type { ThreadRouteTarget } from "../../threadRoutes";
import {
  evenLine,
  fitShares,
  moveLine,
  paneBoxes,
  paneCapacity,
  paneColumns,
  paneLines,
} from "./galaxyPaneGrid";
import {
  fillPanes,
  openInPane,
  openPane,
  openStarted,
  setPaneLayout,
  swapPanes,
  targetKey,
  visiblePanes,
} from "./galaxyPaneGroup";
import { readStoredPanes, writeStoredPanes } from "./galaxyPaneStorage";
import {
  activateAnywhere,
  activePaneOf,
  addWindow,
  closePane,
  closeWindow,
  everyPane,
  foldWindows,
  type GalaxyPaneMove,
  type GalaxyPaneState,
  type GalaxyWindowId,
  groupOf,
  movePane,
  openAnywhere,
  openInAnywhere,
  unfoldWindows,
} from "./galaxyPaneWindows";

const ref = (name: string) => scopeThreadRef(EnvironmentId.make("env"), ThreadId.make(name));
const chat = (name: string): ThreadRouteTarget => ({ kind: "server", threadRef: ref(name) });
const empty = readStoredPanes(null);
const names = (panes: GalaxyPaneState["panes"]) =>
  panes.map(({ target }) => targetKey(target).replace("env:", ""));
const active = (state: GalaxyPaneState) =>
  names(state.panes.filter((pane) => pane.id === state.activeId))[0];
const beside = (...open: string[]) =>
  open.reduce((state, name) => openPane(state, chat(name), "beside"), empty);

describe("open chats", () => {
  it("replaces the chat in use, or adds one beside it", () => {
    const two = beside("a", "b");
    expect(names(two.panes)).toEqual(["a", "b"]);
    expect(two.layout).toBe(2);
    const here = openPane(two, chat("c"), "here");
    expect(names(here.panes)).toEqual(["a", "c"]);
    expect(here.layout).toBe(2);
  });

  it("goes to a chat that is already open instead of opening it twice", () => {
    const state = openPane(beside("a", "b"), chat("a"), "beside");
    expect(names(state.panes)).toEqual(["a", "b"]);
    expect(active(state)).toBe("a");
  });

  it("makes room by replacing the chat used longest ago", () => {
    let state = beside("a", "b", "c", "d", "e", "f");
    state = openPane(state, chat("a"), "here");
    state = openPane(state, chat("g"), "beside");
    expect(names(state.panes)).toEqual(["a", "g", "c", "d", "e", "f"]);
    expect(active(state)).toBe("g");
  });

  it("closes a chat and returns to the one used before it", () => {
    const state = openPane(beside("a", "b", "c"), chat("a"), "here");
    const closed = closePane(state, state.activeId!);
    expect(names(closed.panes)).toEqual(["b", "c"]);
    expect(active(closed)).toBe("c");
    expect(closed.layout).toBe(2);
    expect(closed.closed.map(({ target }) => targetKey(target))).toEqual(["env:a"]);
  });

  it("fills a bigger layout, and keeps the rest waiting in a smaller one", () => {
    const four = setPaneLayout(beside("a"), 4, [ref("a"), ref("b"), ref("c"), ref("d"), ref("e")]);
    expect(names(four.panes)).toEqual(["a", "b", "c", "d"]);
    const two = setPaneLayout(four, 2, []);
    expect(names(visiblePanes(two, 6))).toContain("a");
    expect(visiblePanes(two, 6)).toHaveLength(2);
    expect(names(visiblePanes(setPaneLayout(two, 4, []), 6))).toEqual(["a", "b", "c", "d"]);
  });

  it("puts a waiting chat in the chosen visible slot without hiding its neighbor", () => {
    const two = setPaneLayout(beside("a", "b", "c", "d"), 2, []);
    const shown = visiblePanes(two, 6);
    expect(names(shown)).toEqual(["c", "d"]);
    const next = openInPane(two, chat("a"), shown[1]!.id);
    expect(names(visiblePanes(next, 6))).toEqual(["c", "a"]);
    expect(names(next.panes).toSorted()).toEqual(["a", "b", "c", "d"]);
  });

  it("swaps two chats, and drops a chat into the pane it lands on", () => {
    const state = beside("a", "b", "c");
    const [a, , c] = state.panes;
    expect(names(swapPanes(state, a!.id, c!.id).panes)).toEqual(["c", "b", "a"]);
    const dropped = openInPane(state, chat("d"), a!.id);
    expect(names(dropped.panes)).toEqual(["d", "b", "c"]);
    expect(active(dropped)).toBe("d");
  });

  it("opens new chats beside the others, however many are unsent", () => {
    const draft = (id: string) => ({ kind: "draft", draftId: DraftId.make(id) }) as const;
    const one = openPane(beside("a", "b"), draft("one"), "beside");
    const two = openPane(one, draft("two"), "beside");
    expect(names(visiblePanes(two, 6)).toSorted()).toEqual(["a", "b", "draft:one", "draft:two"]);
    expect(active(two)).toBe("draft:two");
  });

  describe("one message to several models", () => {
    const DRAFT = DraftId.make("new");
    const withDraft = () => openPane(beside("a"), { kind: "draft", draftId: DRAFT }, "beside");

    it("puts the first chat in the draft's pane and the others beside it", () => {
      const state = openStarted(withDraft(), DRAFT, [ref("x"), ref("y")], false);
      expect(names(visiblePanes(state, 6)).toSorted()).toEqual(["a", "x", "y"]);
      expect(active(state)).toBe("x");
    });

    it("keeps the draft while a model still waits in it", () => {
      const state = openStarted(withDraft(), DRAFT, [ref("x")], true);
      expect(names(visiblePanes(state, 6)).toSorted()).toEqual(["a", "draft:new", "x"]);
    });

    it("leaves someone who went on in another chat there", () => {
      const elsewhere = openPane(withDraft(), chat("a"), "here");
      expect(active(openStarted(elsewhere, DRAFT, [ref("x"), ref("y")], false))).toBe("a");
    });
  });

  it("shows the chats used last when the window is too small, with the one in use", () => {
    const state = openPane(beside("a", "b", "c", "d"), chat("a"), "here");
    expect(names(visiblePanes(state, 2))).toEqual(["a", "d"]);
  });
});

describe("fitting chats on a screen", () => {
  it.each([
    ["1920x1080 beside the list", 6, 1636, 1040, 3],
    ["1280x800 beside the list", 4, 996, 760, 2],
    ["a tall monitor", 2, 796, 1880, 1],
    ["a tall monitor", 3, 796, 1880, 1],
    ["a wide monitor", 2, 1636, 1040, 2],
  ])("lays out %s with %i chats", (_screen, count, width, height, columns) => {
    expect(paneColumns(count, width, height)).toBe(columns);
  });

  it("counts what fits", () => {
    expect(paneCapacity(1636, 1040)).toBe(6);
    expect(paneCapacity(996, 760)).toBe(4);
    expect(paneCapacity(700, 500)).toBe(1);
  });
});

it("starts empty when the stored panes cannot be read", () => {
  expect(readStoredPanes("{broken")).toEqual(empty);
  expect(readStoredPanes('{"panes":[],"layout":5,"activeId":null}')).toEqual(empty);
});

describe("Chat windows", () => {
  const add = (state: GalaxyPaneState, windowId: GalaxyWindowId, ...open: string[]) =>
    open.reduce((next, name) => openAnywhere(next, chat(name), "beside", windowId), state);
  /** a to d are the main chats, x and y are in another window. */
  const fourAndTwo = () => add(addWindow(beside("a", "b", "c", "d"), "w", false), "w", "x", "y");
  const inWindow = (state: GalaxyPaneState, windowId: GalaxyWindowId) =>
    names(groupOf(state, windowId).panes);
  const idOf = (state: GalaxyPaneState, name: string) =>
    everyPane(state).find((pane) => names([pane])[0] === name)!.id;
  const inUse = (state: GalaxyPaneState) => {
    const pane = activePaneOf(state);
    return [state.inUse, pane === null ? null : names([pane])[0]];
  };
  const move = (
    state: GalaxyPaneState,
    name: string,
    to: GalaxyWindowId,
    how: GalaxyPaneMove,
    onto: string | null,
  ) => movePane(state, idOf(state, name), to, how, onto === null ? null : idOf(state, onto));

  it("goes to the window a chat is open in instead of opening it twice", () => {
    const state = openAnywhere(fourAndTwo(), chat("b"), "beside", "w");
    expect(everyPane(state)).toHaveLength(6);
    expect(inUse(state)).toEqual([null, "b"]);
  });

  it("moves a chat to another window under the same id", () => {
    const before = fourAndTwo();
    const state = move(before, "a", "w", "beside", "x");
    expect(inWindow(state, null)).toEqual(["b", "c", "d"]);
    expect(inWindow(state, "w")).toEqual(["x", "a", "y"]);
    expect(idOf(state, "a")).toBe(idOf(before, "a"));
    expect(inUse(state)).toEqual(["w", "a"]);
  });

  it("swaps two chats of different windows", () => {
    const state = move(fourAndTwo(), "x", null, "swap", "c");
    expect(inWindow(state, null)).toEqual(["a", "b", "x", "d"]);
    expect(inWindow(state, "w")).toEqual(["c", "y"]);
    expect(inUse(state)).toEqual([null, "x"]);
  });

  it("takes a chat from another window into the pane it is dropped on", () => {
    const before = fourAndTwo();
    const state = openInAnywhere(before, chat("y"), idOf(before, "a"));
    expect(inWindow(state, null)).toEqual(["y", "b", "c", "d"]);
    expect(inWindow(state, "w")).toEqual(["x"]);
  });

  it("puts a chat into a window that has none", () => {
    const state = move(addWindow(beside("a", "b"), "w", false), "a", "w", "beside", null);
    expect(inWindow(state, null)).toEqual(["b"]);
    expect(inWindow(state, "w")).toEqual(["a"]);
  });

  it("keeps every chat while a monitor is away, and puts them back after it returns", () => {
    const before = fourAndTwo();
    const away = foldWindows(before, () => true);
    expect(inWindow(away, null).toSorted()).toEqual(["a", "b", "c", "d", "x", "y"]);
    expect(inUse(away)).toEqual([null, "y"]);
    expect(away.layout).toBe(before.layout);
    // Also when the app is restarted in between.
    const back = unfoldWindows(readStoredPanes(writeStoredPanes(away)));
    expect(inWindow(back, null)).toEqual(["a", "b", "c", "d"]);
    expect(inWindow(back, "w")).toEqual(["x", "y"]);
    expect(groupOf(back, "w").layout).toBe(2);
    expect(back.layout).toBe(4);
    expect(inUse(back)).toEqual(["w", "y"]);
  });

  it("keeps chats that had no room, when both windows are full", () => {
    const main = beside("a", "b", "c", "d", "e", "f");
    const full = add(addWindow(main, "w", false), "w", "u", "v", "w", "x", "y", "z");
    const away = foldWindows(full, () => true);
    expect(away.panes).toHaveLength(12);
    // A new chat takes the place of a main one, not of one that waits for its monitor.
    const opened = openAnywhere(away, chat("new"), "beside", null);
    const back = unfoldWindows(readStoredPanes(writeStoredPanes(opened)));
    expect(inWindow(back, "w")).toEqual(["u", "v", "w", "x", "y", "z"]);
    expect(inWindow(back, null)).toHaveLength(6);
    expect(inWindow(back, null)).toContain("new");
  });

  it("does not bring back a chat closed while its monitor was away", () => {
    const away = foldWindows(fourAndTwo(), () => true);
    const back = unfoldWindows(closePane(away, idOf(away, "x")));
    expect(inWindow(back, "w")).toEqual(["y"]);
    const without = closePane(closePane(away, idOf(away, "x")), idOf(away, "y"));
    expect(unfoldWindows(without).windows).toEqual([]);
  });

  it("puts the chats of a closed window among the main ones, and the rest within reach", () => {
    const closed = closeWindow(fourAndTwo(), "w");
    expect(closed.windows).toEqual([]);
    expect(inWindow(closed, null)).toEqual(["a", "b", "c", "d", "x", "y"]);
    expect(inUse(closed)).toEqual([null, "y"]);
    const full = add(addWindow(beside("a", "b", "c", "d", "e"), "w", false), "w", "x", "y");
    const over = closeWindow(full, "w");
    expect(inWindow(over, null)).toEqual(["a", "b", "c", "d", "e", "y"]);
    expect(over.closed.map(({ target }) => targetKey(target))).toEqual(["env:x"]);
  });

  it("comes back after a restart with the same chats, places, sizes and unsent chats", () => {
    const draft = { kind: "draft", draftId: DraftId.make("unsent") } as const;
    const shares = { rows: [1], columns: [[0.7, 0.3]] };
    const before = openAnywhere(fourAndTwo(), draft, "beside", null);
    const state: GalaxyPaneState = {
      ...activateAnywhere(before, idOf(before, "b")),
      shares: { "2x2": shares },
    };
    const restored = readStoredPanes(writeStoredPanes(state));
    expect(inWindow(restored, null)).toEqual(inWindow(state, null));
    expect(inWindow(restored, null)).toContain("draft:unsent");
    expect(inWindow(restored, "w")).toEqual(["x", "y"]);
    expect(restored.shares).toEqual({ "2x2": shares });
    expect(inUse(restored)).toEqual([null, "b"]);
  });

  it("reads what older versions saved, and drops only the parts it cannot read", () => {
    const old = {
      panes: [{ id: "1", thread: "env:a" }],
      layout: 2,
      activeId: "1",
    };
    expect(inWindow(readStoredPanes(JSON.stringify(old)), null)).toEqual(["a"]);
    const damaged = { ...old, windows: [{ id: "../x" }], shares: "wide", drafts: 7, inUse: 3 };
    const read = readStoredPanes(JSON.stringify(damaged));
    expect(inWindow(read, null)).toEqual(["a"]);
    expect(read.windows).toEqual([]);
    expect(read.shares).toEqual({});
  });

  it("never opens one chat twice from saved data with the same id twice", () => {
    const pane = { id: "1", thread: "env:a" };
    const group = { panes: [pane], layout: 1, activeId: "1" };
    const read = readStoredPanes(
      JSON.stringify({
        ...group,
        windows: [
          { ...group, id: "w" },
          { ...group, id: "w" },
        ],
      }),
    );
    expect(everyPane(read)).toHaveLength(1);
    expect(read.windows).toHaveLength(1);
  });

  it("fills a window, keeping the pane of a chat that is already there", () => {
    const state = beside("a", "b");
    const filled = fillPanes(state, [ref("c"), ref("b")]);
    expect(names(filled.panes)).toEqual(["c", "b"]);
    expect(filled.panes[1]!.id).toBe(state.panes[1]!.id);
    expect(active(filled)).toBe("b");
  });
});

describe("sharing out the room", () => {
  const WIDE = [1600, 900] as const;

  it("moves only the two chats beside the line, and stops while both can be read", () => {
    const even = fitShares(undefined, 3, 3, ...WIDE);
    const moved = moveLine(even, { row: 0, column: 0 }, 0.05, ...WIDE);
    expect(moved.columns[0]![0]).toBeCloseTo(1 / 3 + 0.05);
    expect(moved.columns[0]![2]).toBeCloseTo(1 / 3);
    const far = moveLine(even, { row: 0, column: 0 }, 5, ...WIDE);
    expect(far.columns[0]![1]! * WIDE[0]).toBeCloseTo(380);
    expect(evenLine(far, { row: 0, column: 0 }).columns[0]![0]).toBeCloseTo(1 / 3);
  });

  it("gives each row its own lines, and every chat a place inside the window", () => {
    const shares = fitShares(undefined, 5, 3, ...WIDE);
    expect(paneLines(shares).map(({ line }) => line)).toEqual([
      { row: 0, column: 0 },
      { row: 0, column: 1 },
      { row: 0, column: null },
      { row: 1, column: 0 },
    ]);
    for (const { left, top, width, height } of paneBoxes(shares)) {
      expect(left + width).toBeLessThanOrEqual(1.0001);
      expect(top + height).toBeLessThanOrEqual(1.0001);
    }
  });

  it("keeps every chat readable in a smaller window, and ignores sizes that do not fit", () => {
    const saved = { rows: [1], columns: [[0.8, 0.2]] };
    const small = fitShares(saved, 2, 2, 1000, 900);
    expect(small.columns[0]![1]! * 1000).toBeGreaterThanOrEqual(379);
    const wrong = { rows: [1], columns: [[0.8, -1]] };
    expect(fitShares(wrong, 2, 2, ...WIDE).columns).toEqual([[0.5, 0.5]]);
    expect(fitShares(saved, 3, 3, ...WIDE).columns[0]).toHaveLength(3);
  });
});
