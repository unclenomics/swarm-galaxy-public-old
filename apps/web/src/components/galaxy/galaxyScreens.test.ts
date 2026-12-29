import { describe, expect, it } from "vite-plus/test";

import {
  isScreenChatId,
  resolveActiveScreens,
  screenChatId,
  switchScreenKind,
  type GalaxyScreenId,
  type SavedGalaxyScreens,
} from "./galaxyScreens";

const THREE: ReadonlyArray<GalaxyScreenId> = ["1", "2", "3"];
const TWO: ReadonlyArray<GalaxyScreenId> = ["1", "2"];
const ONE: ReadonlyArray<GalaxyScreenId> = ["1"];

describe("galaxyScreens", () => {
  it("defaults three screens to Main, Chat, Main with no Backlog kind", () => {
    expect(resolveActiveScreens(THREE)).toEqual([
      { id: "1", kind: "main", chatId: "screen-1", canSwitchToChat: true },
      { id: "2", kind: "chat", chatId: null, canSwitchToChat: false },
      { id: "3", kind: "main", chatId: "screen-3", canSwitchToChat: true },
    ]);
  });

  it("refuses to switch away the last Main screen", () => {
    const oneScreen = switchScreenKind(ONE, undefined, "1", "chat", () => false);
    expect(oneScreen).toBeNull();

    const twoScreens = switchScreenKind(TWO, undefined, "1", "chat", () => false);
    expect(twoScreens).toBeNull();

    // Switch screen 3 to Chat -> screen 1 is now the last Main and cannot switch to Chat.
    const step1 = switchScreenKind(THREE, undefined, "3", "chat", () => false)!;
    expect(step1).not.toBeNull();
    expect(resolveActiveScreens(THREE, step1.screens)).toEqual([
      { id: "1", kind: "main", chatId: "screen-1", canSwitchToChat: false },
      { id: "2", kind: "chat", chatId: null, canSwitchToChat: false },
      { id: "3", kind: "chat", chatId: "screen-3", canSwitchToChat: false },
    ]);
    expect(switchScreenKind(THREE, step1.screens, "1", "chat", () => false)).toBeNull();
  });

  it("lets any screen become Main or Chat, giving two Chat screens distinct groups", () => {
    // 1: Main, 2: Chat (null), 3: Main -> switch 2 to Main -> all 3 Main.
    const allMain = switchScreenKind(THREE, undefined, "2", "main", () => true)!;
    expect(resolveActiveScreens(THREE, allMain.screens).map((s) => s.kind)).toEqual([
      "main",
      "main",
      "main",
    ]);

    // Switch 1 to Chat -> claims null (the main chats) since no other Chat owns null.
    const oneChat = switchScreenKind(THREE, allMain.screens, "1", "chat", (id) => id === null)!;
    expect(oneChat.activeChatId).toBeNull();

    // Switch 3 to Chat -> gets its own screen-3 group, distinct from screen 1's null.
    const twoChats = switchScreenKind(THREE, oneChat.screens, "3", "chat", (id) => id === null)!;
    expect(twoChats.activeChatId).toBe("screen-3");
    const resolved = resolveActiveScreens(THREE, twoChats.screens);
    expect(resolved).toEqual([
      { id: "1", kind: "chat", chatId: null, canSwitchToChat: false },
      { id: "2", kind: "main", chatId: null, canSwitchToChat: false },
      { id: "3", kind: "chat", chatId: "screen-3", canSwitchToChat: false },
    ]);
    // Screen 2 is now the last Main and cannot be switched away.
    expect(switchScreenKind(THREE, twoChats.screens, "2", "chat", () => true)).toBeNull();
  });

  it("falls back to Main on screen 1 if disconnecting monitors leaves only Chat screens", () => {
    const saved: SavedGalaxyScreens = {
      "1": { kind: "chat", chatId: null },
      "2": { kind: "chat", chatId: "screen-2" },
      "3": { kind: "main", chatId: "screen-3" },
    };
    const two = resolveActiveScreens(TWO, saved);
    expect(two.map((s) => s.kind)).toEqual(["main", "chat"]);
    expect(two[0]!.canSwitchToChat).toBe(false);

    // Explicitly adding a Main must keep the fallback Main and the disconnected screen.
    const switched = switchScreenKind(TWO, saved, "2", "main", () => false)!;
    expect(resolveActiveScreens(TWO, switched.screens).map((s) => s.kind)).toEqual([
      "main",
      "main",
    ]);
    expect(switched.screens["3"]).toEqual(saved["3"]);

    // When screen 3 reconnects, the saved 3-screen layout comes right back.
    const three = resolveActiveScreens(THREE, saved);
    expect(three.map((s) => s.kind)).toEqual(["chat", "chat", "main"]);
    expect(three[2]!.canSwitchToChat).toBe(false);
  });

  it("identifies screen chat ids cleanly", () => {
    expect(isScreenChatId(screenChatId("1"))).toBe(true);
    expect(isScreenChatId(screenChatId("2"))).toBe(true);
    expect(isScreenChatId(screenChatId("3"))).toBe(true);
    expect(isScreenChatId("second")).toBe(false);
  });
});
