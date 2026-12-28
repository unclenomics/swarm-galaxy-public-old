import type * as Context from "effect/Context";
import { page, userEvent } from "vite-plus/test/browser";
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
import { useGalaxyPaneStore } from "./galaxyPaneStore";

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
async function openGalaxy(monitors: number, width: number, height: number) {
  localStorage.clear();
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  useGalaxyPaneStore.setState({
    panes: [{ id: "harbor", target: { kind: "server", threadRef: HARBOR } }],
    layout: 1,
    activeId: "harbor",
    fullId: null,
    used: ["harbor"],
    closed: [],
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
  await using stack = new AsyncDisposableStack();
  let count = monitors;
  const listeners = new Set<(count: number) => void>();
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
    revealThreadPopout: async () => {},
    revealWindow: reveal,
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
  stack.use(installFakeEnvironment([harbor, forest], { galaxyBoard: true, acceptCommands: true }));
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
  return {
    app,
    screen,
    reveal,
    windows: () => windows.filter((child) => !child.closed).length,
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
