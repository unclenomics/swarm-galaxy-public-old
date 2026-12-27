import { describe, expect, it } from "vite-plus/test";
import {
  fitGalaxyWindow,
  galaxyScreens,
  locateGalaxyWindow,
  rememberGalaxyWindow,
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
