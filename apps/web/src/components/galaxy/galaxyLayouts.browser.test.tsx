import * as DateTime from "effect/DateTime";
import type * as Context from "effect/Context";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import * as primaryAuth from "~/environments/primary/auth";
import {
  announceThread,
  ENVIRONMENT_ID,
  type FakeDriver,
  type FakeThread,
  installFakeEnvironment,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { oneChoice, questionChat } from "../../../test/needsYouExamples";
import { openApp } from "../../../test/openApp";
import { useComposerDraftStore } from "../../composerDraftStore";
import { readLayouts, useGalaxyLayouts } from "./galaxyLayouts";
import { readStoredPanes } from "./galaxyPaneStorage";
import { useGalaxyPaneStore } from "./galaxyPaneStore";

const BOARD = "https://board.test/pass/";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the sign-in gate asks a web server no test has; everything after it is the app's own
vi.mock("~/environments/primary/auth", { spy: true });
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the board is another web page, which these tests answer for
vi.mock("~/state/galaxy", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useGalaxyBoardAddress: () => ({ status: "ready", url: "https://board.test/pass/" }),
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the socket is the only fake layer below the app, and everything above it is the app's own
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

const NAMES = ["harbor", "forest", "tower", "bridge", "market", "garden"] as const;
type Name = (typeof NAMES)[number];
const worker = (name: string, ticket: string, status: "running" | "completed"): FakeThread => ({
  ...threadWithHistory(name, 1),
  title: `[app][1BOT][desk][${ticket}]`,
  shell: { status },
});
const chats: ReadonlyArray<FakeThread> = [
  ...NAMES.map((name) => ({
    ...threadWithHistory(name, 1),
    ...(name === "tower" || name === "garden"
      ? { shell: { pinnedAt: DateTime.makeUnsafe("2026-01-02T00:00:00Z") } }
      : {}),
  })),
  worker("one", "AB-1", "running"),
  worker("two", "AB-2", "running"),
  worker("done", "AB-3", "completed"),
  worker("other", "AB-9", "running"),
];

const SPRINTS = {
  ok: true,
  sprints: [
    { id: 4, name: "Now", state: "active", items: ["AB-1", "AB"] },
    { id: 5, name: "Next", state: "planned", items: ["AB-9"] },
  ],
  history: {
    sprints: {
      4: {
        tickets: [
          ["AB-2", "AB", 0, []],
          ["AB-3", "AB", 0, []],
        ],
      },
    },
  },
};

function answerBoard(): Disposable {
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith(BOARD)) return real(input, init);
    const response = new Response(JSON.stringify(url.endsWith("api/todo-sprint") ? SPRINTS : {}));
    Object.defineProperty(response, "url", { value: BOARD });
    return response;
  };
  return {
    [Symbol.dispose]: () => {
      globalThis.fetch = real;
    },
  };
}

const target = (name: string) => ({
  kind: "server" as const,
  threadRef: { environmentId: ENVIRONMENT_ID, threadId: threadWithHistory(name, 0).id },
});
const group = (names: ReadonlyArray<Name>, layout: 1 | 2 | 4 | 6) => ({
  panes: names.map((name) => ({ id: name, target: target(name) })),
  layout,
  activeId: names[0] ?? null,
  fullId: null,
  used: [],
  shares: {},
});

/** What the desktop app remembers between two runs, which is only what was written down. */
function startAgain() {
  useGalaxyPaneStore.setState(readStoredPanes(localStorage.getItem("swarm-galaxy:panes:v1")), true);
  useGalaxyLayouts.setState({
    ...readLayouts(localStorage.getItem("swarm-galaxy:layouts:v1")),
    asked: null,
  });
}

function forgetLastTest() {
  localStorage.clear();
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  startAgain();
  localStorage.setItem(
    "swarm-galaxy:view",
    JSON.stringify({
      environmentId: null,
      chatOpen: true,
      chatThreadKey: null,
      chatCovers: true,
    }),
  );
}

/** Four chats in the main Chat window and two in another one. */
function openFourAndTwo() {
  useGalaxyPaneStore.setState({
    ...group(["harbor", "forest", "tower", "bridge"], 4),
    closed: [],
    windows: [
      { ...group(["market", "garden"], 2), id: "second", folded: false, onOneMonitor: false },
    ],
    inUse: null,
  });
}

/** The app in a desktop shell whose monitors the test plugs and unplugs. */
async function openDesktop(monitors: number) {
  await using stack = new AsyncDisposableStack();
  const listeners = new Set<(count: number) => void>();
  const windows: Window[] = [];
  const copies: unknown[] = [];
  let count = monitors;
  const realOpen = window.open.bind(window);
  const open = vi.spyOn(window, "open").mockImplementation((url, name, features) => {
    const child = realOpen(url, name, `${features},width=1300,height=900`);
    if (child) windows.push(child);
    return child;
  });
  const bridge = {
    onGalaxyDisplays: (listener: (count: number) => void) => {
      listeners.add(listener);
      listener(count);
      return () => listeners.delete(listener);
    },
    allowThreadPopout: async () => {},
    revealThreadPopout: async () => {},
    copyGalaxyPlacements: async (next: ReadonlyArray<unknown>) => {
      copies.push(...next);
    },
    revealWindow: async () => {},
    closeMainWindow: async () => {},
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
    get: (own, name: string) =>
      own[name as keyof typeof bridge] ?? (/^on[A-Z]/.test(name) ? () => () => {} : undefined),
  }) as unknown as NonNullable<typeof window.desktopBridge>;
  stack.defer(() => {
    delete window.desktopBridge;
    for (const child of windows) child.close();
    open.mockRestore();
  });
  stack.use(installFakeEnvironment([...chats], { galaxyBoard: true, acceptCommands: true }));
  stack.use(answerBoard());
  stack.use(
    vi
      .spyOn(primaryAuth, "resolveInitialServerAuthGateState")
      .mockResolvedValue({ status: "authenticated" }),
  );
  await page.viewport(1600, 900);
  const screen = stack.use(await openApp("/galaxy"));
  const app = stack.move();
  return {
    app,
    screen,
    copies,
    windows: () => windows.filter((child) => !child.closed),
    plug: (next: number) => {
      count = next;
      for (const listener of listeners) listener(next);
    },
    /** The window with these chats, wherever it is. */
    windowWith: (name: Name) =>
      [window, ...windows.filter((child) => !child.closed)].find((host) =>
        titles(host).includes(`Thread ${name}`),
      )!,
  };
}

const until = <T,>(check: () => T) => vi.waitFor(check, { timeout: 15_000 });
const panes = (host: Window) =>
  Array.from(host.document.querySelectorAll<HTMLElement>("[data-galaxy-pane]")).toSorted(
    (a, b) => Number(a.style.order) - Number(b.style.order),
  );
const titles = (host: Window) =>
  panes(host).map((pane) => pane.querySelector("[data-galaxy-pane-title]")!.textContent);
const named = (...names: ReadonlyArray<Name>) => names.map((name) => `Thread ${name}`);
const paneOf = (host: Window, name: Name) =>
  panes(host).find((pane) => pane.textContent.includes(`Thread ${name}`))!;
const messageBox = (host: Window, name: Name) =>
  paneOf(host, name).querySelector<HTMLElement>("[data-testid=composer-editor]");
const button = (host: Window, name: string) =>
  Array.from(host.document.querySelectorAll<HTMLElement>("button")).find(
    (entry) => (entry.getAttribute("aria-label") ?? entry.textContent) === name,
  )!;
const needsYouButton = (host: Window) =>
  host.document.querySelector<HTMLElement>("[data-needs-you-button]");
const toggleNeedsYou = (host: Window) => {
  host.document.body.dispatchEvent(
    new KeyboardEvent("keydown", { key: "i", ctrlKey: true, bubbles: true, cancelable: true }),
  );
};
const menuRow = (host: Window, text: string) =>
  Array.from(host.document.querySelectorAll<HTMLElement>("[data-slot=popover-popup] button")).find(
    (entry) => entry.textContent.startsWith(text),
  )!;
/** Every window's chats, the main ones first. */
const arrangement = (desktop: { windows: () => ReadonlyArray<Window> }) =>
  [window, ...desktop.windows()].map(titles).filter((shown) => shown.length > 0);

function drag(from: Element) {
  const data = new DataTransfer();
  const send = (to: Element, kind: string) =>
    to.dispatchEvent(new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer: data }));
  send(from, "dragstart");
  return { over: (to: Element) => send(to, "dragenter"), drop: (to: Element) => send(to, "drop") };
}

/** Types where the caret is, in a window the test's keyboard does not reach. */
function typeIn(host: Window, box: HTMLElement, text: string) {
  box.focus();
  if (box.isContentEditable) {
    host.getSelection()?.selectAllChildren(box);
    host.getSelection()?.collapseToEnd();
  }
  host.document.execCommand("insertText", false, text);
}

// The app opens its small windows once, so this comes before the other tests.
it("opens the small windows that were open when the app was closed", async () => {
  forgetLastTest();
  localStorage.setItem(
    "swarm-galaxy:small-windows:v1",
    JSON.stringify([`${ENVIRONMENT_ID}:garden`, "damaged"]),
  );
  const desktop = await openDesktop(1);
  await using _app = desktop.app;
  await until(() => {
    expect(desktop.windows()).toHaveLength(1);
    expect(desktop.windows()[0]!.document.body.textContent).toContain("Answer 0 for garden");
  });
  expect(desktop.windows()[0]!.name).toMatch(/^t3-thread-popout:\d+:environment-render:garden$/);
});

it("opens again with the same chats in the same windows, and loses none with a monitor", async () => {
  forgetLastTest();
  openFourAndTwo();
  const both = [named("harbor", "forest", "tower", "bridge"), named("market", "garden")];
  {
    const desktop = await openDesktop(2);
    await using _app = desktop.app;
    await until(() => expect(arrangement(desktop)).toEqual(both));
  }
  startAgain();
  const desktop = await openDesktop(2);
  await using _app = desktop.app;
  await until(() => expect(arrangement(desktop)).toEqual(both));

  // The other monitor is gone: everything is in the window that is left.
  desktop.plug(1);
  await until(() => expect(desktop.windows()).toHaveLength(0));
  await until(() => expect(titles(window)).toHaveLength(4));
  const list = () => button(window, "2 more open");
  await until(() => expect(list()).toBeTruthy());

  desktop.plug(2);
  await until(() => expect(arrangement(desktop)).toEqual(both));
});

it("moves a chat to another window by dragging it, with its unsent text", async () => {
  forgetLastTest();
  openFourAndTwo();
  const desktop = await openDesktop(2);
  await using _app = desktop.app;
  await until(() => expect(arrangement(desktop)).toHaveLength(2));
  const main = desktop.windowWith("harbor");
  const second = desktop.windowWith("market");
  await until(() => expect(messageBox(main, "forest")).toBeTruthy());
  typeIn(main, messageBox(main, "forest")!, "Half a");
  await until(() => expect(messageBox(main, "forest")!.textContent).toBe("Half a"));

  const moving = drag(paneOf(main, "forest").querySelector("[data-galaxy-pane-bar]")!);
  moving.over(paneOf(second, "market"));
  // It says where the chat lands before it is let go.
  const zones = () =>
    Array.from(paneOf(second, "market").querySelectorAll<HTMLElement>("[data-galaxy-pane-drop]"));
  await until(() =>
    expect(zones().map((zone) => zone.textContent)).toEqual(["Swap", "Move beside"]),
  );
  moving.drop(zones()[1]!);
  await until(() => expect(titles(second)).toEqual(named("market", "forest", "garden")));
  expect(titles(main)).toEqual(named("harbor", "tower", "bridge"));

  await until(() => expect(messageBox(second, "forest")?.textContent).toBe("Half a"));
  typeIn(second, messageBox(second, "forest")!, " thought");
  await until(() => expect(messageBox(second, "forest")!.textContent).toBe("Half a thought"));

  // Closing that window keeps its chats, next to the others.
  second.close();
  await until(() => expect(desktop.windows()).toHaveLength(1));
  const all = () => useGalaxyPaneStore.getState().panes.map((pane) => pane.target);
  await until(() => expect(all()).toHaveLength(6));
  await until(() => expect(messageBox(main, "forest")?.textContent).toBe("Half a thought"));
  // The app may be quitting, which closes its windows too: the next start still knows this one.
  const stored = readStoredPanes(localStorage.getItem("swarm-galaxy:panes:v1"));
  expect(stored.windows).toHaveLength(1);
});

it("saves two layouts, switches between them and goes back", async () => {
  forgetLastTest();
  openFourAndTwo();
  const desktop = await openDesktop(2);
  await using _app = desktop.app;
  const both = [named("harbor", "forest", "tower", "bridge"), named("market", "garden")];
  await until(() => expect(arrangement(desktop)).toEqual(both));
  const main = () => desktop.windows()[0]!;
  const save = async (name: string) => {
    button(main(), "Chat layouts").click();
    const input = await until(() => {
      const found = main().document.querySelector<HTMLInputElement>(
        "[aria-label='Name for what is open now']",
      );
      expect(found).not.toBeNull();
      return found!;
    });
    typeIn(main(), input, name);
    await until(() => expect(input.value).toBe(name));
    button(main(), "Save").click();
    await until(() =>
      expect(useGalaxyLayouts.getState().layouts.map((layout) => layout.name)).toContain(name),
    );
  };
  await save("Everything");
  expect(desktop.copies).toContainEqual(["chat", expect.stringMatching(/^chat:.+-main$/)]);
  expect(desktop.copies).toContainEqual(["chat:second", expect.stringMatching(/^chat:.+-0$/)]);

  // The menu stays open after saving.
  menuRow(main(), "Pinned chats").click();
  await until(() => expect(titles(main())).toEqual(named("tower")));
  expect(arrangement(desktop)[1]).toEqual(named("market", "garden"));
  await save("Pins");

  button(main(), "Chat layouts").click();
  await until(() => expect(menuRow(main(), "Everything")).toBeTruthy());
  menuRow(main(), "Everything").click();
  await until(() => expect(arrangement(desktop)).toEqual(both));

  button(main(), "Chat layouts").click();
  await until(() => expect(menuRow(main(), "Pins")).toBeTruthy());
  menuRow(main(), "Pins").click();
  await until(() => expect(titles(main())).toEqual(named("tower")));

  button(main(), "Chat layouts").click();
  await until(() => expect(menuRow(main(), "Back to what was open before")).toBeTruthy());
  menuRow(main(), "Back to what was open before").click();
  await until(() => expect(arrangement(desktop)).toEqual(both));

  // Both are there after a restart.
  startAgain();
  expect(useGalaxyLayouts.getState().layouts.map(({ name }) => name)).toEqual([
    "Everything",
    "Pins",
  ]);
});

it("fills the chats with the workers running in the sprint, from the command palette", async () => {
  forgetLastTest();
  useGalaxyPaneStore.setState({ ...group(["harbor"], 1), closed: [], windows: [], inUse: null });
  localStorage.setItem("swarm-galaxy:has-board:v1", "1");
  const desktop = await openDesktop(1);
  await using _app = desktop.app;
  await until(() => expect(titles(window)).toEqual(named("harbor")));
  button(window, "Find or open a chat").click();
  const search = desktop.screen.getByRole("combobox");
  await expect.element(search).toBeVisible();
  await userEvent.keyboard("workers running in the current sprint");
  await until(() =>
    expect(document.querySelector("[role=option]")?.textContent).toContain("sprint"),
  );
  await userEvent.keyboard("{Enter}");
  await until(() => expect(titles(window).toSorted()).toEqual(["AB-1", "AB-2"]));

  // The chats that were open are one click away.
  button(window, "Chat layouts").click();
  await until(() => expect(menuRow(window, "Back to what was open before")).toBeTruthy());
  menuRow(window, "Back to what was open before").click();
  await until(() => expect(titles(window)).toEqual(named("harbor")));
});

it("gives one chat more room by dragging the line, and keeps it", async () => {
  forgetLastTest();
  useGalaxyPaneStore.setState({
    ...group(["harbor", "forest"], 2),
    closed: [],
    windows: [],
    inUse: null,
  });
  const desktop = await openDesktop(1);
  await using _app = desktop.app;
  await until(() => expect(titles(window)).toHaveLength(2));
  const widths = () => panes(window).map((pane) => pane.getBoundingClientRect().width);
  const [before] = widths();
  const line = desktop.screen.getByRole("separator").first();
  (line.element() as HTMLElement).focus();
  await userEvent.keyboard("{ArrowRight}{ArrowRight}");
  await until(() => expect(widths()[0]).toBeGreaterThan(before! + 10));
  const wide = widths()[0]!;
  expect(
    readStoredPanes(localStorage.getItem("swarm-galaxy:panes:v1")).shares["2x2"]!.columns[0]![0],
  ).toBeGreaterThan(0.5);
  await desktop.screen.getByRole("button", { name: "Show one chat" }).click();
  await desktop.screen.getByRole("button", { name: "Show 2 chats" }).click();
  await until(() => expect(widths()[0]).toBeCloseTo(wide, 0));
});

const reach = (dock: Element) => {
  const { left, right } = dock.getBoundingClientRect();
  const bar = dock.querySelector("[data-galaxy-chat-bar]")!;
  for (const entry of bar.querySelectorAll("button")) {
    const own = entry.getBoundingClientRect();
    if (own.width === 0) continue;
    expect(own.left).toBeGreaterThanOrEqual(left);
    expect(own.right).toBeLessThanOrEqual(right);
  }
};

it("keeps every button in reach over the board, however wide the window is", async () => {
  forgetLastTest();
  openFourAndTwo();
  const desktop = await openDesktop(1);
  await using _app = desktop.app;
  for (const width of [1280, 1024, 1000, 896, 853, 768, 700, 640]) {
    await page.viewport(width, 640);
    await until(() => {
      const dock = document.querySelector("[data-galaxy-chat-dock=cover]")!;
      expect(dock.getBoundingClientRect().width).toBe(width);
      expect(dock.querySelector("[data-galaxy-waiting-chats]")).not.toBeNull();
      reach(dock);
    });
  }
});

it.each([440, 360])(
  "keeps every button in reach in a %i pixel chat beside the board",
  async (width) => {
    forgetLastTest();
    openFourAndTwo();
    localStorage.setItem("swarm-galaxy:chat-width:v1", String(width));
    const desktop = await openDesktop(1);
    await using _app = desktop.app;
    await until(() => expect(button(window, "Show the board beside one chat")).toBeTruthy());
    button(window, "Show the board beside one chat").click();
    await until(() => {
      const dock = document.querySelector("[data-galaxy-chat-dock=beside]")!;
      expect(dock.getBoundingClientRect().width).toBe(width);
      expect(button(window, "5 more open")).toBeTruthy();
      reach(dock);
    });
  },
);

it("shows what waits in another Chat window, in reach at 440 pixels, and keeps what is typed there", async () => {
  forgetLastTest();
  openFourAndTwo();
  const desktop = await openDesktop(2);
  await using _app = desktop.app;
  await until(() => expect(arrangement(desktop)).toHaveLength(2));
  const main = desktop.windowWith("harbor");
  const second = desktop.windowWith("market");
  announceThread(questionChat("harbor", "Thread harbor", [{ ...oneChoice, options: [] }]));

  const dock = second.document.querySelector<HTMLElement>("[data-galaxy-chat-dock=window]")!;
  for (const width of [1280, 896, 700, 640, 560, 520, 500, 480, 460, 440]) {
    dock.style.width = `${width}px`;
    await until(() => {
      expect(dock.getBoundingClientRect().width).toBe(width);
      reach(dock);
      expect(needsYouButton(second)).toBeNull();
      expect(needsYouButton(main)).toBeNull();
    });
  }
  toggleNeedsYou(second);
  const field = () =>
    second.document.querySelector<HTMLTextAreaElement>("[data-needs-you-list] textarea");
  await until(() => expect(field()?.matches(":enabled")).toBe(true));
  typeIn(second, field()!, "Because");
  await until(() => expect(field()!.value).toBe("Because"));

  // The list would lose it on its way to the main window, so it stays.
  toggleNeedsYou(main);
  expect(main.document.querySelector("[data-needs-you-list]")).toBeNull();
  expect(field()!.value).toBe("Because");
  field()!.select();
  second.document.execCommand("delete");
  await until(() => expect(field()!.value).toBe(""));
  toggleNeedsYou(main);
  await until(() => expect(main.document.querySelector("[data-needs-you-list]")).not.toBeNull());
  expect(field()).toBeNull();
  toggleNeedsYou(main);
  await until(() => expect(main.document.querySelector("[data-needs-you-list]")).toBeNull());
});
