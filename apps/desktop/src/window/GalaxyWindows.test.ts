import * as NodeEvents from "node:events";

import type { BrowserWindow, Rectangle, Screen } from "electron";
import { describe, expect, it } from "vite-plus/test";

import type { GalaxyPlacement } from "../settings/DesktopAppSettings.ts";
import {
  fitGalaxyWindow,
  galaxyScreens,
  galaxyView,
  keepPlacements,
  locateGalaxyWindow,
  placementView,
  rememberGalaxyWindow,
  watchGalaxyWindows,
} from "./GalaxyWindows.ts";

const left = { id: 47, workArea: { x: -1920, y: -80, width: 1920, height: 1040 } };
const center = { id: 3, workArea: { x: 0, y: 0, width: 1536, height: 824 } };
const right = { id: 19, workArea: { x: 1536, y: 200, width: 720, height: 1240 } };
const displays = galaxyScreens([right, center, left]);

describe("Galaxy desktop placement", () => {
  it("orders work areas from the left regardless of primary, scale or enumeration order", () => {
    expect(locateGalaxyWindow("galaxy", displays, [])?.bounds).toEqual(left.workArea);
    expect(locateGalaxyWindow("chat", displays, [])?.bounds).toEqual(center.workArea);
    expect(locateGalaxyWindow("backlog", displays, [])?.bounds).toEqual(right.workArea);
  });

  it("keeps a moved chat on the same monitor through a rotation, disconnect and relaunch", () => {
    const bounds = { x: 1608, y: 324, width: 576, height: 992 };
    const saved = rememberGalaxyWindow("chat", displays, right, bounds, false);
    const rotated = { ...right, workArea: { x: 1536, y: 0, width: 1280, height: 680 } };
    expect(locateGalaxyWindow("chat", [left, center, rotated], [saved])?.bounds).toEqual({
      x: 1664,
      y: 68,
      width: 1024,
      height: 544,
    });
    const fallback = locateGalaxyWindow("chat", [center], [saved])!.bounds;
    expect(fallback.x).toBeGreaterThanOrEqual(0);
    expect(fallback.x + fallback.width).toBeLessThanOrEqual(center.workArea.width);
    expect(fallback.y + fallback.height).toBeLessThanOrEqual(center.workArea.height);
    const extra = rememberGalaxyWindow("chat", [center], center, fallback, false);
    expect(locateGalaxyWindow("chat", displays, [extra, saved])?.bounds).toEqual(bounds);
  });

  it("brings an off-screen window fully inside the new work area and preserves maximization", () => {
    const saved = rememberGalaxyWindow(
      "backlog",
      displays,
      right,
      { x: 1760, y: -80, width: 980, height: 1592 },
      true,
    );
    expect(locateGalaxyWindow("backlog", displays, [saved])).toEqual({
      bounds: right.workArea,
      maximized: true,
    });
    expect(locateGalaxyWindow("backlog", [], [saved])).toBeUndefined();
  });

  it("keeps the board in view beside a Chat window on the only monitor", () => {
    for (const workArea of [
      { x: 0, y: 0, width: 1536, height: 816 },
      { x: 0, y: 0, width: 1280, height: 672 },
      { x: 0, y: 0, width: 911, height: 464 },
    ]) {
      const { bounds } = locateGalaxyWindow("chat", [{ id: 1, workArea }], [])!;
      expect(bounds.x + bounds.width).toBe(workArea.width);
      expect(bounds.height).toBe(workArea.height);
      expect(bounds.width).toBeGreaterThanOrEqual(400);
      expect(bounds.x).toBeGreaterThan(workArea.width / 2);
    }
  });

  it("avoids a saved monitor now occupied by another screen", () => {
    const saved = rememberGalaxyWindow("chat", displays, center, center.workArea, false);
    expect(locateGalaxyWindow("chat", displays, [saved], [center.id, right.id])?.bounds).toEqual(
      left.workArea,
    );
  });

  it("opens Chat on the free monitor when the board was moved to Chat's usual one", () => {
    const screens = galaxyScreens([left, center]);
    const board = rememberGalaxyWindow("galaxy", screens, center, center.workArea, false);
    expect(locateGalaxyWindow("chat", screens, [board])?.bounds).toEqual(left.workArea);
  });

  it("shrinks a window that no longer fits its monitor and leaves one that fits alone", () => {
    const laptop = { x: 0, y: 0, width: 1280, height: 672 };
    expect(fitGalaxyWindow({ x: 300, y: 40, width: 1700, height: 1000 }, laptop)).toEqual(laptop);
    const small = { x: 100, y: 50, width: 900, height: 600 };
    expect(fitGalaxyWindow(small, laptop)).toEqual(small);
    expect(fitGalaxyWindow({ ...small, x: 700 }, laptop)).toEqual({ ...small, x: 380 });
  });
});

const overlap = (a: Rectangle, b: Rectangle) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

function fakeWindow(start: Rectangle) {
  let bounds = start;
  let destroyed = false;
  const events = new NodeEvents.EventEmitter();
  const fake = Object.assign(events, {
    webContents: Object.assign(new NodeEvents.EventEmitter(), { send: () => {} }),
    isDestroyed: () => destroyed,
    isMinimized: () => false,
    isFullScreen: () => false,
    isMaximized: () => false,
    getBounds: () => bounds,
    setBounds: (next: Rectangle) => {
      bounds = next;
      events.emit("move");
    },
  });
  return {
    window: fake as unknown as BrowserWindow,
    bounds: () => bounds,
    /** The user moves it. */
    drag: (next: Rectangle) => fake.setBounds(next),
    close: () => {
      fake.emit("close");
      destroyed = true;
      fake.emit("closed");
    },
  };
}

/** A run of the app, with the places the last one saved. */
function start(monitors: readonly (typeof left)[], saved: readonly GalaxyPlacement[] = []) {
  let connected = monitors;
  let placements = saved;
  const screen = Object.assign(new NodeEvents.EventEmitter(), {
    getAllDisplays: () => connected,
    getDisplayMatching: (bounds: Rectangle) =>
      [...connected].sort((a, b) => overlap(b.workArea, bounds) - overlap(a.workArea, bounds))[0],
  });
  const tasks = new Set<() => void>();
  const settle = () => {
    for (const task of tasks) {
      tasks.delete(task);
      task();
    }
  };
  const main = fakeWindow({ x: 100, y: 100, width: 1200, height: 700 });
  const watched = watchGalaxyWindows(
    main.window,
    screen as unknown as Screen,
    saved,
    (next) => {
      placements = next;
    },
    (_ms, task) => {
      tasks.add(task);
      return () => tasks.delete(task);
    },
  );
  const open = (name: string) => {
    const child = fakeWindow({ x: 300, y: 200, width: 600, height: 500 });
    watched.register(name, child.window);
    return child;
  };
  return {
    main,
    open,
    settle,
    copy: watched.copy,
    saved: () => placements,
    connect: (next: readonly (typeof left)[]) => {
      connected = next;
      screen.emit("display-removed");
      settle();
    },
  };
}

describe("more than one Chat window", () => {
  const CHAT = "sg-workspace-chat-1";
  const second = (n: number) => `sg-workspace-chat-${n}~second`;

  it("tells the windows apart by their names, however often they were opened", () => {
    expect(galaxyView("sg-workspace-chat-12")).toBe("chat");
    expect(galaxyView("sg-workspace-chat-13~a1")).toBe("chat:a1");
    expect(galaxyView("sg-workspace-backlog")).toBe("backlog");
    expect(galaxyView("sg-workspace-backlog-4")).toBe("backlog");
    expect(galaxyView("t3-thread-popout:4:env:thread")).toBeUndefined();
    expect(placementView("t3-thread-popout:4:env:thread")).toBe("thread:env:thread");
    expect(placementView("t3-thread-popout:4")).toBeUndefined();
  });

  it("opens on the free monitor, and over the main chats when there is none", () => {
    const three = start(displays);
    three.open(CHAT);
    expect(three.open(second(2)).bounds()).toEqual(right.workArea);
    const two = start([left, center]);
    const chat = two.open(CHAT);
    const over = two.open(second(2)).bounds();
    expect(chat.bounds()).toEqual(center.workArea);
    expect(over.x).toBeGreaterThan(center.workArea.x);
    expect(overlap(over, center.workArea)).toBe(over.width * over.height);
  });

  it("comes back to its monitor after a restart, and after the monitor was away", () => {
    const first = start([left, center]);
    first.open(CHAT);
    const window = first.open(second(2));
    const place = { x: 200, y: 100, width: 700, height: 600 };
    window.drag(place);
    window.close();

    const again = start([left, center], first.saved());
    again.open(CHAT);
    const reopened = again.open(second(2));
    expect(reopened.bounds()).toEqual(place);
    reopened.close();
    again.connect([center]);
    again.connect([left, center]);
    expect(again.open(second(3)).bounds()).toEqual(place);
  });

  it("keeps its first place when it was never moved", () => {
    const first = start(displays);
    first.open(CHAT);
    const place = first.open(second(2)).bounds();
    // In another order, the free monitor would be another one.
    const again = start(displays, first.saved());
    expect(again.open(second(1)).bounds()).toEqual(place);
  });

  it("gives a saved layout the places it had, moving windows that are open", () => {
    const app = start([left, center]);
    const chat = app.open(CHAT);
    const before = { x: 40, y: 60, width: 800, height: 600 };
    chat.drag(before);
    app.copy([["chat", "chat:saved"]]);
    chat.drag({ x: -1800, y: 0, width: 900, height: 700 });
    app.copy([["chat:saved", "chat"]]);
    expect(chat.bounds()).toEqual(before);
    // A window that was never moved had no place, so it goes back to the usual one.
    app.copy([["chat:never-moved", "chat"]]);
    expect(chat.bounds()).toEqual(center.workArea);
  });

  it("puts a small window back without touching the main one, and leaves a new one alone", () => {
    const first = start([left, center]);
    const main = first.main.bounds();
    const small = first.open("t3-thread-popout:1:env:a");
    expect(small.bounds()).toEqual({ x: 300, y: 200, width: 600, height: 500 });
    const place = { x: -1500, y: 90, width: 500, height: 640 };
    small.drag(place);
    small.close();
    expect(first.main.bounds()).toEqual(main);
    const again = start([left, center], first.saved());
    expect(again.open("t3-thread-popout:1:env:a").bounds()).toEqual(place);
    // Its monitor is gone, so it comes to the one that is left.
    const laptop = start([center], first.saved());
    const shown = laptop.open("t3-thread-popout:1:env:a").bounds();
    expect(overlap(shown, center.workArea)).toBe(shown.width * shown.height);
  });

  it("does not let many small windows push out the place of the board", () => {
    const board = rememberGalaxyWindow("galaxy", displays, left, left.workArea, false);
    const small = Array.from({ length: 300 }, (_, index) =>
      rememberGalaxyWindow(`thread:${index}`, displays, left, left.workArea, false),
    );
    const kept = keepPlacements([...small, board]);
    expect(kept).toContain(board);
    expect(kept.length).toBeLessThan(60);
  });
});
