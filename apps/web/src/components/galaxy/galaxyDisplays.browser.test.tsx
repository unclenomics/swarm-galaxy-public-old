import type * as Context from "effect/Context";
import { commands, page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import * as primaryAuth from "~/environments/primary/auth";
import {
  dispatchedCommands,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";
import { useComposerDraftStore } from "../../composerDraftStore";
import { getGalaxyThemeById } from "./galaxyTheme";
import { readStoredPanes } from "./galaxyPaneStorage";
import { useGalaxyPaneStore } from "./galaxyPaneStore";

const browser = vi.hoisted(() => ({
  navigate: vi.fn(),
  next: 0,
  secondLink: "#browser-tab-00ad2021-94b5-4eb4-9162-af1a23bcceff",
}));
vi.mock("~/browser/ServerBrowserSurface", async () => {
  const { useImperativeHandle, useLayoutEffect } = await import("react");
  return {
    ServerBrowserSurface({
      ref,
      onControl,
    }: {
      ref: import("react").Ref<{ navigate: (url: string) => void }>;
      onControl: (control: { controller: string }) => void;
    }) {
      useImperativeHandle(ref, () => ({ navigate: browser.navigate }));
      useLayoutEffect(() => {
        onControl({ controller: "you" });
      }, [onControl]);
      return null;
    },
  };
});
vi.mock("../preview/openPreviewSession", async () => {
  const { applyPreviewServerSnapshot } = await import("~/previewStateStore");
  const AsyncResult = await import("effect/reactivity/AsyncResult");
  return {
    openPreviewSession: async ({ threadRef }: { threadRef: typeof HARBOR }) => {
      const snapshot = {
        threadId: threadRef.threadId,
        tabId: "keyboard-" + ++browser.next,
        ...(threadRef.threadId === HARBOR.threadId ? {} : { tabLink: browser.secondLink }),
        runtime: "server",
        navStatus: { _tag: "Idle" },
        canGoBack: false,
        canGoForward: false,
        updatedAt: new Date().toISOString(),
      } as const;
      applyPreviewServerSnapshot(threadRef, snapshot);
      return AsyncResult.success(snapshot);
    },
  };
});
vi.mock("~/environments/primary/auth", { spy: true });
vi.mock("~/state/galaxy", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useGalaxyBoardAddress: () => ({ status: "ready", url: "about:blank" }),
}));
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const harbor = threadWithHistory("harbor", 2);
const forest = threadWithHistory("forest", 1);

const HARBOR = { environmentId: ENVIRONMENT_ID, threadId: harbor.id };

/** The Galaxy page in a desktop window whose monitors the test plugs and unplugs. */
async function openGalaxy(
  monitors: number,
  width: number,
  height: number,
  options?: { readonly preserveStorage?: boolean; readonly serverBrowser?: boolean },
) {
  if (!options?.preserveStorage) {
    localStorage.clear();
    useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
    useGalaxyPaneStore.setState({
      panes: [{ id: "harbor", target: { kind: "server", threadRef: HARBOR } }],
      layout: 1,
      activeId: "harbor",
      fullId: null,
      used: ["harbor"],
      closed: [],
      windows: [],
      inUse: null,
    });
    localStorage.setItem(
      "swarm-galaxy:view",
      JSON.stringify({ environmentId: null, chatOpen: true, chatThreadKey: null }),
    );
    // What the small chat of the last version had saved.
    localStorage.setItem(
      "swarm-galaxy:chat-drafts:v1",
      JSON.stringify({ state: { text: { "environment-render:harbor": "Half a" } }, version: 0 }),
    );
  } else {
    useGalaxyPaneStore.setState(
      readStoredPanes(localStorage.getItem("swarm-galaxy:panes:v1")),
      true,
    );
  }
  await using stack = new AsyncDisposableStack();
  let count = monitors;
  const listeners = new Set<(count: number) => void>();
  const fullscreenByWindow = new Map<string | undefined, boolean>();
  const fullscreenListeners = new Set<{
    readonly frameName: string | undefined;
    readonly listener: (fullscreen: boolean) => void;
  }>();
  const windows: Window[] = [];
  const realOpen = window.open.bind(window);
  const open = vi.spyOn(window, "open").mockImplementation((url, name, features) => {
    const child = realOpen(url, name, `${features},width=1000,height=700`);
    if (child) windows.push(child);
    return child;
  });
  const reveal = vi.fn(async () => {});
  const bridge = {
    onGalaxyDisplays: (listener: (count: number) => void) => {
      listeners.add(listener);
      listener(count);
      return () => listeners.delete(listener);
    },
    allowThreadPopout: async () => {},
    revealThreadPopout: vi.fn(async (_name: string) => {}),
    hideGalaxyMain: async () => true,
    revealWindow: reveal,
    getWindowFullscreenState: () => fullscreenByWindow.get(undefined) === true,
    setWindowFullscreen: async (fullscreen: boolean, frameName?: string) => {
      fullscreenByWindow.set(frameName, fullscreen);
      for (const entry of fullscreenListeners) {
        if (entry.frameName === frameName) entry.listener(fullscreen);
      }
      return fullscreen;
    },
    onWindowFullscreenStateChange: (
      listener: (fullscreen: boolean) => void,
      frameName?: string,
    ) => {
      const entry = { frameName, listener };
      fullscreenListeners.add(entry);
      return () => fullscreenListeners.delete(entry);
    },
    getWindowZoomFactor: () => 1,
    getLocalEnvironmentEnabled: () => true,
    getLocalEnvironmentBearerToken: async () => "render",
    getLocalEnvironmentBootstraps: () => [
      {
        id: "primary",
        label: "Render scenarios",
        httpBaseUrl: window.location.origin,
        wsBaseUrl: window.location.origin.replace(/^http/, "ws"),
      },
    ],
  };
  // The rest of the app subscribes to native events that never fire here.
  window.desktopBridge = new Proxy(bridge, {
    get: (target, name: string) =>
      target[name as keyof typeof bridge] ?? (/^on[A-Z]/.test(name) ? () => () => {} : undefined),
  }) as unknown as NonNullable<typeof window.desktopBridge>;
  stack.defer(() => {
    delete window.desktopBridge;
    for (const child of windows) child.close();
    open.mockRestore();
  });
  const first = options?.serverBrowser
    ? {
        ...harbor,
        items: harbor.items.map((item) =>
          item.type === "assistant_message" && item.ordinal === 1
            ? { ...item, text: "[Second browser](" + browser.secondLink + ")" }
            : item,
        ),
      }
    : harbor;
  stack.use(
    installFakeEnvironment([first, forest], {
      galaxyBoard: true,
      acceptCommands: true,
      capabilities: { serverBrowser: options?.serverBrowser === true },
    }),
  );
  stack.use(
    vi
      .spyOn(primaryAuth, "resolveInitialServerAuthGateState")
      .mockResolvedValue({ status: "authenticated" }),
  );
  await page.viewport(width, height);
  const screen = stack.use(await openApp("/galaxy"));
  const app = stack.move();
  const chatWindow = () =>
    windows.find(
      (child) => !child.closed && child.document.querySelector("[data-galaxy-chat-dock]"),
    );
  const openWindows = () => windows.filter((child) => !child.closed);
  return {
    app,
    screen,
    reveal,
    revealChild: bridge.revealThreadPopout,
    openWindows,
    fullscreenOf: (frameName?: string) => fullscreenByWindow.get(frameName) === true,
    windows: () => openWindows().length,
    chatWindow,
    chatWindowOpens: async () => {
      await vi.waitFor(() => expect(chatWindow()).toBeDefined());
      return chatWindow()!.document;
    },
    openChat: () => {
      const frame = board() as HTMLIFrameElement;
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { type: "sg-shell-open", target: "chat", open: true },
          source: frame.contentWindow,
          origin: window.location.origin,
        }),
      );
    },
    plug: (next: number) => {
      count = next;
      for (const listener of listeners) listener(next);
    },
  };
}

const box = (element: Element) => element.getBoundingClientRect();
const dock = () => document.querySelector("[data-galaxy-chat-dock]")!;
const board = () => document.querySelector("iframe[data-galaxy-board-frame]")!;
const messageBox = (page: Document | undefined) =>
  page?.querySelector<HTMLElement>("[data-galaxy-chat-dock] [data-testid=composer-editor]") ?? null;
const until = <T,>(check: () => T) => vi.waitFor(check, { timeout: 10_000 });

it("removes only the chosen screen and restores it without losing the draft", async () => {
  const galaxy = await openGalaxy(2, 1280, 720);
  await using _app = galaxy.app;
  const first = await galaxy.chatWindowOpens();
  const control = (doc: Document, label: string) =>
    doc.querySelector<HTMLButtonElement>(`[data-screen-controls] button[aria-label="${label}"]`);
  await until(() => expect(messageBox(first)?.textContent).toBe("Half a"));
  expect(control(document, "Add screen")?.disabled).toBe(true);
  control(first, "Remove this screen")!.click();
  await until(() => expect(galaxy.windows()).toBe(0));
  await until(() => expect(messageBox(document)?.textContent).toBe("Half a"));
  expect(control(document, "Remove this screen")).toBeNull();
  control(document, "Add screen")!.click();
  const second = await galaxy.chatWindowOpens();
  await until(() => expect(messageBox(second)?.textContent).toBe("Half a"));
  control(document, "Remove this screen")!.click();
  await until(() => expect(control(second, "Remove this screen")).toBeNull());
  control(second, "Add screen")!.click();
  await until(() => expect(galaxy.reveal).toHaveBeenCalled());
  await until(() => expect(control(second, "Remove this screen")).not.toBeNull());
  expect(galaxy.chatWindow()?.document).toBe(second);
  expect(messageBox(second)?.textContent).toBe("Half a");
});

it("remembers removed screens and restores the third without closing Chat", async () => {
  const remove = '[aria-label="Remove this screen"]';
  {
    const galaxy = await openGalaxy(3, 1280, 720);
    await using _app = galaxy.app;
    const chat = await galaxy.chatWindowOpens();
    await until(() => expect(galaxy.windows()).toBe(2));
    const third = galaxy.openWindows().find((child) => child.document !== chat)!;
    third.document.querySelector<HTMLButtonElement>(remove)!.click();
    await until(() => expect(galaxy.windows()).toBe(1));
    expect(galaxy.chatWindow()?.document).toBe(chat);
  }
  const again = await openGalaxy(3, 1280, 720, { preserveStorage: true });
  await using _app = again.app;
  const chat = await again.chatWindowOpens();
  expect(again.windows()).toBe(1);
  chat.querySelector<HTMLButtonElement>('[aria-label="Add screen"]')!.click();
  await until(() => expect(again.windows()).toBe(2));
  expect(again.chatWindow()?.document).toBe(chat);
});

it("keeps an unsent message and the open chat through every monitor change", async () => {
  const galaxy = await openGalaxy(1, 1280, 640);
  await using _app = galaxy.app;
  // The text typed in the last version's chat is there, and only moved once.
  await until(() => expect(messageBox(document)?.textContent).toBe("Half a"));
  expect(localStorage.getItem("swarm-galaxy:chat-drafts:v1")).toBeNull();
  await userEvent.click(messageBox(document)!);
  await userEvent.keyboard("{End} thought");
  await until(() => expect(messageBox(document)!.textContent).toBe("Half a thought"));

  galaxy.plug(2);
  const popped = await galaxy.chatWindowOpens();
  await until(() => expect(messageBox(popped)?.textContent).toBe("Half a thought"));
  await until(() => expect(popped.body.textContent).toContain("Answer 1 for harbor"));
  expect(document.querySelector("[data-galaxy-chat-dock]")).toBeNull();
  // The search field gets a microphone, and the hidden field of the list's filter does not.
  await until(() => expect(popped.querySelectorAll(".galaxy-field-mic")).toHaveLength(1));

  galaxy.plug(3);
  await until(() => expect(galaxy.windows()).toBe(2));
  expect(messageBox(galaxy.chatWindow()!.document)?.textContent).toBe("Half a thought");

  galaxy.plug(1);
  await until(() => expect(messageBox(document)?.textContent).toBe("Half a thought"));
  expect(galaxy.chatWindow()).toBeUndefined();
  await until(() => expect(dock().textContent).toContain("Answer 1 for harbor"));
  // Chat shares the laptop screen with the board instead of covering it.
  expect(box(dock()).right).toBeLessThanOrEqual(box(board()).left + 1);
  expect(box(board()).width).toBeGreaterThanOrEqual(680);

  galaxy.plug(2);
  const again = await galaxy.chatWindowOpens();
  await until(() => expect(messageBox(again)?.textContent).toBe("Half a thought"));
});

it.each([
  { screenSize: "1920x1080 at 150%", width: 1280, height: 640, covers: false },
  { screenSize: "1366x768 at 125%", width: 1093, height: 534, covers: true },
  { screenSize: "1280x720 at 150%", width: 853, height: 400, covers: true },
])(
  "reads, replies and returns to the board on a $screenSize laptop",
  async ({ width, height, covers }) => {
    const galaxy = await openGalaxy(1, width, height);
    await using _app = galaxy.app;
    const { screen } = galaxy;
    await until(() => expect(messageBox(document)?.textContent).toBe("Half a"));
    const send = () => dock().querySelector("[data-chat-composer-form] button[type=submit]")!;
    const back = screen.getByRole("button", { name: covers ? "Back to board" : "Close chat" });
    await until(() => {
      for (const control of [messageBox(document)!, send(), back.first().element()]) {
        const { left, top, right, bottom } = box(control);
        expect(Math.min(left, top)).toBeGreaterThanOrEqual(0);
        expect(right).toBeLessThanOrEqual(width);
        expect(bottom).toBeLessThanOrEqual(height);
      }
      expect(box(dock().querySelector(".messages-timeline-scroll")!).height).toBeGreaterThan(120);
      expect(box(dock()).right > box(board()).left + 1).toBe(covers);
    });

    await back.first().click();
    await until(() => expect(document.querySelector("[data-galaxy-chat-dock]")).toBeNull());
    expect(box(board()).width).toBe(width);

    // The board's CHAT tab reopens it.
    galaxy.openChat();
    await until(() => expect(messageBox(document)?.textContent).toBe("Half a"));
    await userEvent.click(messageBox(document)!);
    await userEvent.keyboard("{End} plan");
    await until(() => expect(messageBox(document)!.textContent).toBe("Half a plan"));
    await userEvent.click(send());
    await until(() => expect(JSON.stringify(dispatchedCommands())).toContain("Half a plan"));
    await until(() => expect(messageBox(document)!.textContent).toBe(""));
  },
);

const fromScreenBoard = (host: Window, data: object) => {
  const frame = host.document.querySelector<HTMLIFrameElement>("iframe[data-galaxy-board-frame]")!;
  host.dispatchEvent(
    new MessageEvent("message", {
      data,
      source: frame.contentWindow,
      origin: window.location.origin,
    }),
  );
};

it("refreshes screen colors on Main to Chat and back, even for the same theme id", async () => {
  const galaxy = await openGalaxy(3, 1280, 640);
  await using _app = galaxy.app;
  await until(() => expect(galaxy.windows()).toBe(2));
  const [chat, main] = galaxy.openWindows();
  const frame = () => main!.document.querySelector("iframe[data-galaxy-board-frame]");
  const accent = (host: Window) =>
    host.document
      .querySelector<HTMLElement>("[data-galaxy-chat-dock]")
      ?.style.getPropertyValue("--th-accent");
  const theme = getGalaxyThemeById("olive");
  const change = (host: Window, color: string) =>
    fromScreenBoard(host, {
      type: "sg-theme-changed",
      ...theme,
      colors: { ...theme.colors, accent: color },
    });

  await until(() => expect(frame()).not.toBeNull());
  const remainingBoard = document.querySelector<HTMLIFrameElement>(
    "iframe[data-galaxy-board-frame]",
  )!;
  const requested = vi.fn();
  remainingBoard.contentWindow!.addEventListener("message", (event) => {
    if (event.data?.type === "sg-theme-request") requested();
  });
  change(main!, "#123456");
  fromScreenBoard(main!, { type: "sg-screen-switch", kind: "chat" });
  await until(() => expect(accent(main!)).toBe("#123456"));
  await until(() => expect(requested).toHaveBeenCalled());
  change(window, "#654321");
  await until(() => expect(accent(main!)).toBe("#654321"));
  main!.document.querySelector<HTMLButtonElement>("[data-galaxy-screen-kind='main']")!.click();
  await until(() => expect(frame()).not.toBeNull());
  const returnedBoard = main!.document.querySelector<HTMLIFrameElement>(
    "iframe[data-galaxy-board-frame]",
  )!;
  returnedBoard.contentWindow!.addEventListener("message", (event) => {
    if (event.data?.type === "sg-theme-request") change(main!, "#abcdef");
  });
  returnedBoard.dispatchEvent(new Event("load"));
  await until(() => expect(accent(chat!)).toBe("#abcdef"));
  fromScreenBoard(main!, { type: "sg-screen-switch", kind: "chat" });
  await until(() => expect(accent(main!)).toBe("#abcdef"));
});

it("runs three screens as Main or Chat with no extra top strip, per-screen full screen, and restart persistence", async () => {
  let screen2Name = "";
  let screen3Name = "";
  {
    const galaxy = await openGalaxy(3, 1280, 640);
    await using _app = galaxy.app;
    await until(() => expect(galaxy.windows()).toBe(2));
    const [win2, win3] = galaxy.openWindows();
    screen2Name = win2!.name;
    screen3Name = win3!.name;
    expect(screen2Name).toMatch(/^sg-workspace-chat-\d+$/);
    expect(screen3Name).toMatch(/^sg-workspace-backlog-\d+$/);

    // No extra top strip anywhere across all three screens.
    for (const host of [window, win2!, win3!]) {
      expect(host.document.querySelector("[data-galaxy-window]")).toBeNull();
    }

    // Default 3-screen layout: Screen 1 Main, Screen 2 Chat, Screen 3 Main.
    await until(() => {
      expect(document.querySelector("iframe[data-galaxy-board-frame]")).not.toBeNull();
      expect(win2!.document.querySelector("[data-galaxy-chat-dock]")).not.toBeNull();
      expect(win3!.document.querySelector("iframe[data-galaxy-board-frame]")).not.toBeNull();
    });

    // Switching the last Chat to Main must not put its chat over the first board.
    const firstBoard = board();
    win2!.document.querySelector<HTMLButtonElement>("[data-galaxy-screen-kind='main']")!.click();
    await until(() => {
      expect(win2!.document.querySelector("iframe[data-galaxy-board-frame]")).not.toBeNull();
      expect(board()).toBe(firstBoard);
      expect(Boolean(dock())).toBe(false);
      expect(win3!.document.querySelector("iframe[data-galaxy-board-frame]")).not.toBeNull();
    });
    fromScreenBoard(win2!, { type: "sg-screen-switch", kind: "chat" });
    await until(() =>
      expect(win2!.document.querySelector("[data-galaxy-chat-dock]")).not.toBeNull(),
    );

    // Switch Screen 3 (Main) to Chat from its own board top bar -> two Chat screens now.
    fromScreenBoard(win3!, { type: "sg-screen-switch", kind: "chat" });
    await until(() => {
      expect(win3!.document.querySelector("[data-galaxy-chat-dock]")).not.toBeNull();
      expect(win3!.document.querySelector("iframe[data-galaxy-board-frame]")).toBeNull();
    });

    // Screen 1 is now the last Main and cannot be switched away to Chat.
    fromScreenBoard(window, { type: "sg-screen-switch", kind: "chat" });
    expect(document.querySelector("iframe[data-galaxy-board-frame]")).not.toBeNull();
    expect(document.querySelector("[data-galaxy-chat-dock]")).toBeNull();

    // Two Chat screens each hold their own chats: Screen 2 keeps harbor, Screen 3 opens forest.
    await until(() => expect(win2!.document.body.textContent).toContain("Answer 1 for harbor"));
    const forestRow = await until(() => {
      const btn = Array.from(
        win3!.document.querySelectorAll<HTMLElement>(
          "[data-galaxy-chat-threads] [role='button'], [data-galaxy-chat-threads] button",
        ),
      ).find((el) => el.textContent?.includes("Thread forest"));
      expect(btn).toBeTruthy();
      return btn!;
    });
    forestRow.click();
    await until(() => expect(win3!.document.body.textContent).toContain("Answer 0 for forest"));
    expect(win2!.document.body.textContent).not.toContain("Answer 0 for forest");

    // Switch Screen 2 from Chat to Main using its own top bar button.
    const toMainOn2 = win2!.document.querySelector<HTMLButtonElement>(
      "[data-galaxy-screen-switch] [data-galaxy-screen-kind='main']",
    )!;
    expect(toMainOn2).not.toBeNull();
    toMainOn2.click();
    await until(() => {
      expect(win2!.document.querySelector("iframe[data-galaxy-board-frame]")).not.toBeNull();
      expect(win2!.document.querySelector("[data-galaxy-chat-dock]")).toBeNull();
    });

    expect(board()).toBe(firstBoard);
    expect(Boolean(dock())).toBe(false);
    expect(win3!.document.body.textContent).toContain("Answer 0 for forest");

    // Now Screen 1 can switch to Chat (Screen 2 is Main), and Screen 2 becomes the last Main.
    fromScreenBoard(window, { type: "sg-screen-switch", kind: "chat" });
    await until(() => {
      expect(document.querySelector("[data-galaxy-chat-dock]")).not.toBeNull();
      expect(document.querySelector("iframe[data-galaxy-board-frame]")).toBeNull();
    });
    // Screen 2 is the last Main and refuses to switch to Chat.
    fromScreenBoard(win2!, { type: "sg-screen-switch", kind: "chat" });
    expect(win2!.document.querySelector("iframe[data-galaxy-board-frame]")).not.toBeNull();

    // Full screen acts on each screen individually.
    document.querySelector<HTMLButtonElement>("[data-galaxy-screen-fullscreen]")!.click();
    await until(() => expect(galaxy.fullscreenOf(undefined)).toBe(true));
    expect(galaxy.fullscreenOf(screen2Name)).toBe(false);
    expect(galaxy.fullscreenOf(screen3Name)).toBe(false);

    fromScreenBoard(win2!, { type: "sg-screen-fullscreen" });
    await until(() => expect(galaxy.fullscreenOf(screen2Name)).toBe(true));
    expect(galaxy.fullscreenOf(screen3Name)).toBe(false);

    win3!.document.querySelector<HTMLButtonElement>("[data-galaxy-screen-fullscreen]")!.click();
    await until(() => expect(galaxy.fullscreenOf(screen3Name)).toBe(true));

    // Exit fullscreen on Screen 2 only; Screens 1 and 3 stay fullscreen.
    fromScreenBoard(win2!, { type: "sg-screen-fullscreen" });
    await until(() => expect(galaxy.fullscreenOf(screen2Name)).toBe(false));
    expect(galaxy.fullscreenOf(undefined)).toBe(true);
    expect(galaxy.fullscreenOf(screen3Name)).toBe(true);
  }

  // After a restart, the 3-screen Main/Chat layout and each Chat screen's own chats come back.
  {
    const restarted = await openGalaxy(3, 1280, 640, { preserveStorage: true });
    await using _app = restarted.app;
    await until(() => expect(restarted.windows()).toBe(2));
    const [win2, win3] = restarted.openWindows();
    await until(() => {
      expect(document.querySelector("[data-galaxy-chat-dock]")).not.toBeNull();
      expect(win2!.document.querySelector("iframe[data-galaxy-board-frame]")).not.toBeNull();
      expect(win3!.document.querySelector("[data-galaxy-chat-dock]")).not.toBeNull();
    });
    await until(() => expect(document.body.textContent).toContain("Answer 1 for harbor"));
    await until(() => expect(win3!.document.body.textContent).toContain("Answer 0 for forest"));
  }
});

function fillScreenWithBoard() {
  let filling: Element | null = board();
  Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => filling });
  const exit = vi.spyOn(document, "exitFullscreen").mockImplementation(async () => {
    filling = null;
  });
  return {
    fills: () => filling !== null,
    again: () => {
      filling = board();
    },
    [Symbol.dispose]: () => {
      exit.mockRestore();
      Reflect.deleteProperty(document, "fullscreenElement");
    },
  };
}

it("shows what a full screen board opens in its own window", async () => {
  const galaxy = await openGalaxy(1, 1280, 640);
  await using _app = galaxy.app;
  await until(() => expect(messageBox(document)?.textContent).toBe("Half a"));
  using screen = fillScreenWithBoard();

  // The chat is open behind the board. Its button shows it instead of closing it.
  expect(document.querySelector("[data-needs-you-button]")).toBeNull();
  fromScreenBoard(window, { type: "sg-shell-open", target: "chat" });
  await until(() => expect(screen.fills()).toBe(false));
  expect(messageBox(document)?.textContent).toBe("Half a");

  for (const message of [
    { type: "sg-shell-open", target: "thread", ...HARBOR },
    { type: "sg-shell-open", target: "thread", environmentId: ENVIRONMENT_ID, threadId: forest.id },
    { type: "sg-needs-you-open" },
    { type: "sg-shell-open", target: "usage" },
    { type: "sg-shell-open", target: "settings" },
  ]) {
    screen.again();
    fromScreenBoard(window, message);
    await until(() => expect(screen.fills(), JSON.stringify(message)).toBe(false));
  }
});

it("keeps the board full screen while the chats have a window of their own", async () => {
  const galaxy = await openGalaxy(2, 1280, 640);
  await using _app = galaxy.app;
  const popped = await galaxy.chatWindowOpens();
  await until(() => expect(messageBox(popped)?.textContent).toBe("Half a"));
  using screen = fillScreenWithBoard();

  fromScreenBoard(window, { type: "sg-shell-open", target: "chat" });
  fromScreenBoard(window, {
    type: "sg-shell-open",
    target: "thread",
    environmentId: ENVIRONMENT_ID,
    threadId: forest.id,
  });
  await until(() => expect(popped.body.textContent).toContain("Answer 0 for forest"));
  expect(screen.fills()).toBe(true);
});

it("uncovers a docked chat when the desktop window is full screen", async () => {
  const galaxy = await openGalaxy(1, 1280, 640);
  await using _app = galaxy.app;
  await until(() => expect(messageBox(document)?.textContent).toBe("Half a"));
  fromScreenBoard(window, { type: "sg-screen-fullscreen" });
  await until(() => expect(galaxy.fullscreenOf()).toBe(true));
  fromScreenBoard(window, { type: "sg-shell-open", target: "chat" });
  await until(() => expect(galaxy.fullscreenOf()).toBe(false));
  expect(messageBox(document)?.textContent).toBe("Half a");
});

it("opens another chat workspace on one monitor and switches by window identity", async () => {
  const galaxy = await openGalaxy(1, 1440, 900);
  await using _app = galaxy.app;
  await until(() => expect(messageBox(document)?.textContent).toBe("Half a"));
  await galaxy.screen.getByRole("button", { name: "Use the whole window for chats" }).click();
  const mainList = document.querySelector<HTMLElement>("[data-galaxy-chat-threads]")!;
  const handle = document.querySelector<HTMLElement>(
    '[role="separator"][aria-orientation="vertical"][aria-controls]',
  )!;
  await userEvent.dragAndDrop(handle, mainList, { targetPosition: { x: 234, y: 100 } });
  await until(() => expect(box(mainList).width).toBeLessThan(288));
  handle.focus();
  await userEvent.keyboard("{End}");
  await until(() => expect(box(mainList).width).toBe(560));
  await page.viewport(820, 900);
  await until(() => expect(box(mainList).width).toBe(332));
  await page.viewport(710, 900);
  await until(() => expect(handle.isConnected).toBe(false));
  await page.viewport(1440, 900);
  await until(() => expect(box(mainList).width).toBe(560));
  const hosts = (doc: Document) => [
    ...doc.querySelectorAll<HTMLButtonElement>("[data-galaxy-chat-host]"),
  ];
  await galaxy.screen.getByRole("button", { name: "New Chat window", exact: true }).click();
  const second = await galaxy.chatWindowOpens();
  await until(() => expect(hosts(second)).toHaveLength(2));
  for (const doc of [document, second]) {
    const button = doc.querySelector<HTMLButtonElement>("[data-galaxy-header-new-browser]")!;
    expect(button.previousElementSibling?.hasAttribute("data-galaxy-header-new-chat")).toBe(true);
    expect(button.getAttribute("aria-label")).toBe("New browser");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    button.focus();
    expect(doc.activeElement).toBe(button);
    button.click();
  }
  expect(hosts(document)[0]?.getAttribute("aria-pressed")).toBe("true");
  expect(hosts(second)[1]?.getAttribute("aria-pressed")).toBe("true");
  expect(messageBox(document)?.textContent).toBe("Half a");
  hosts(second)[0]!.click();
  await until(() => expect(galaxy.reveal).toHaveBeenCalled());
  hosts(document)[1]!.click();
  await until(() => expect(galaxy.revealChild).toHaveBeenCalledWith(second.defaultView!.name));
  // While Windows transfers focus neither document may report having the keyboard.
  const row = (doc: Document, id: string) =>
    doc.querySelector<HTMLElement>(
      `[data-galaxy-chat="${ENVIRONMENT_ID}:${id}"] [data-sidebar-row]`,
    )!;
  await until(() => expect(row(second, "forest")).toBeTruthy());
  row(second, "forest").click();
  await until(() => expect(second.body.textContent).toContain("Answer 0 for forest"));
  using _mainFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  using _childFocus = vi.spyOn(second, "hasFocus").mockReturnValue(false);
  galaxy.reveal.mockClear();
  row(second, "harbor").click();
  await until(() => expect(galaxy.reveal).toHaveBeenCalled());
  galaxy.revealChild.mockClear();
  await userEvent.click(row(document, "forest"));
  await until(() => expect(galaxy.revealChild).toHaveBeenCalledWith(second.defaultView!.name));
  expect(messageBox(document)?.textContent).toBe("Half a");
  expect(second.body.textContent).toContain("Answer 0 for forest");
  galaxy.reveal.mockClear();
  row(second, "harbor").click();
  await until(() => expect(galaxy.reveal).toHaveBeenCalled());
  const divider = second.querySelector<HTMLElement>(
    '[role="separator"][aria-orientation="vertical"][aria-controls]',
  )!;
  const list = second.querySelector<HTMLElement>("[data-galaxy-chat-threads]")!;
  const width = box(list).width;
  divider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  await until(() => expect(box(list).width).toBe(width + 12));
  second.defaultView!.close();
  await until(() => expect(hosts(document)).toHaveLength(1));
  expect(messageBox(document)?.textContent).toBe("Half a");
});

it("keeps Enter in the new browser with a populated composer in either chat window", async () => {
  const galaxy = await openGalaxy(1, 1440, 900, { serverBrowser: true });
  await using _app = galaxy.app;
  await until(() => expect(messageBox(document)?.textContent).toBe("Half a"));
  await galaxy.screen.getByRole("button", { name: "Use the whole window for chats" }).click();
  const navigate = async (doc: Document, draft: string, url: string) => {
    const button = doc.querySelector<HTMLButtonElement>("[data-galaxy-header-new-browser]")!;
    button.focus();
    if (doc === document) await userEvent.keyboard("{Enter}");
    else await commands.popupKeyboard(doc.defaultView!.name, "", true);
    await until(() => {
      const address = doc.querySelector<HTMLInputElement>("[data-preview-url-input]");
      expect(address?.disabled).toBe(false);
      expect(doc.activeElement?.hasAttribute("data-preview-url-input")).toBe(true);
    });
    if (doc === document) await userEvent.keyboard(url + "{Enter}");
    else await commands.popupKeyboard(doc.defaultView!.name, url, true);
    await until(() => expect(browser.navigate).toHaveBeenCalledWith(url));
    expect(messageBox(doc)?.textContent).toBe(draft);
  };
  await navigate(document, "Half a", "https://first.example.test/");
  await galaxy.screen.getByRole("button", { name: "New Chat window", exact: true }).click();
  const second = await galaxy.chatWindowOpens();
  second.querySelector<HTMLButtonElement>("[data-galaxy-header-new-chat]")!.click();
  await until(() => expect(messageBox(second)).toBeTruthy());
  messageBox(second)!.focus();
  await commands.popupKeyboard(second.defaultView!.name, "Second draft", false);
  await until(() => expect(messageBox(second)?.textContent).toBe("Second draft"));
  await navigate(second, "Second draft", "https://second.example.test/");
  expect(messageBox(document)?.textContent).toBe("Half a");
  const link = [...document.querySelectorAll("button")].find(
    (button) => button.textContent === "Second browser",
  );
  expect(link).toBeDefined();
  for (let i = 0; i < 2; i++) {
    galaxy.revealChild.mockClear();
    link!.click();
    await until(() => expect(galaxy.revealChild).toHaveBeenCalledWith(second.defaultView!.name));
  }
  expect(messageBox(second)?.textContent).toBe("Second draft");
  expect(browser.next).toBe(2);
  expect(browser.navigate).toHaveBeenCalledTimes(2);
  expect(
    dispatchedCommands().filter(({ type }) => type.includes("turn") || type.includes("run")),
  ).toEqual([]);
});
