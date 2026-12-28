import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import * as primaryAuth from "~/environments/primary/auth";
import {
  answerRpc,
  dispatchedCommands,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";
import { useGalaxyChatDrafts } from "./galaxyChatDrafts";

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

/** The Galaxy page in a desktop window whose monitors the test plugs and unplugs. */
async function openGalaxy(monitors: number, width: number, height: number) {
  localStorage.clear();
  useGalaxyChatDrafts.setState({ drafts: {} });
  localStorage.setItem(
    "swarm-galaxy:view",
    JSON.stringify({
      environmentId: null,
      chatOpen: true,
      chatThreadKey: "environment-render:harbor",
    }),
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

it("keeps an unsent message, its caret and the open chat through every monitor change", async () => {
  const galaxy = await openGalaxy(1, 1280, 640);
  await using _app = galaxy.app;
  const { screen } = galaxy;
  const message = screen.getByRole("textbox", { name: "Chat message" });
  await userEvent.fill(message, "Half a thought");
  (message.element() as HTMLTextAreaElement).setSelectionRange(4, 6);

  galaxy.plug(2);
  const popped = await galaxy.chatWindowOpens();
  const poppedBox = popped.querySelector("textarea")!;
  expect(poppedBox.value).toBe("Half a thought");
  expect([poppedBox.selectionStart, poppedBox.selectionEnd]).toEqual([4, 6]);
  expect(popped.body.textContent).toContain("Answer 1 for harbor");
  expect(document.querySelector("[data-galaxy-chat-dock]")).toBeNull();

  galaxy.plug(3);
  await vi.waitFor(() => expect(galaxy.windows()).toBe(2));
  expect(galaxy.chatWindow()!.document.querySelector("textarea")!.value).toBe("Half a thought");

  galaxy.plug(1);
  await expect.element(message).toHaveValue("Half a thought");
  expect(galaxy.chatWindow()).toBeUndefined();
  const docked = message.element() as HTMLTextAreaElement;
  expect([docked.selectionStart, docked.selectionEnd]).toEqual([4, 6]);
  expect(document.activeElement).toBe(docked);
  expect(dock().textContent).toContain("Answer 1 for harbor");
  // Chat shares the laptop screen with the board instead of covering it.
  expect(box(dock()).right).toBeLessThanOrEqual(box(board()).left + 1);
  expect(box(board()).width).toBeGreaterThanOrEqual(680);

  galaxy.plug(2);
  await galaxy.chatWindowOpens();
  expect(galaxy.chatWindow()!.document.querySelector("textarea")!.value).toBe("Half a thought");
});

it("sends a new chat that moves to another window on its way", async () => {
  const release = Promise.withResolvers<void>();
  const launched: string[] = [];
  using _launch = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    (input: { readonly threadId: string }) =>
      Effect.promise(async () => {
        launched.push(input.threadId);
        await release.promise;
        return { threadId: input.threadId, sequence: 2 };
      }),
  );
  const galaxy = await openGalaxy(1, 1280, 640);
  await using _app = galaxy.app;
  const { screen } = galaxy;
  await screen.getByRole("button", { name: "New chat", exact: true }).click();
  await userEvent.fill(screen.getByRole("textbox", { name: "Chat message" }), "Plan the pier");
  await screen.getByRole("button", { name: "Send message" }).click();
  await vi.waitFor(() => expect(launched).toHaveLength(1));
  galaxy.plug(2);
  const popped = await galaxy.chatWindowOpens();
  // The message is still on its way, so it cannot be sent twice from the new window.
  expect(popped.querySelector("textarea")!.readOnly).toBe(true);
  release.resolve();
  await vi.waitFor(() => {
    expect(popped.querySelector("textarea")!.value).toBe("");
    expect(JSON.parse(localStorage.getItem("swarm-galaxy:view")!).chatThreadKey).toBe(
      `environment-render:${launched[0]}`,
    );
  });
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
    const message = screen.getByRole("textbox", { name: "Chat message" });
    await userEvent.fill(message, "Unsent on the laptop");
    const send = screen.getByRole("button", { name: "Send message" });
    const back = screen.getByRole("button", { name: covers ? "Back to board" : "Close chat" });
    await vi.waitFor(() => {
      for (const control of [message, send, back]) {
        const { left, top, right, bottom } = box(control.element());
        expect(Math.min(left, top)).toBeGreaterThanOrEqual(0);
        expect(right).toBeLessThanOrEqual(width);
        expect(bottom).toBeLessThanOrEqual(height);
      }
      expect(box(document.querySelector("[data-galaxy-chat-scroll]")!).height).toBeGreaterThan(120);
      expect(box(dock()).right > box(board()).left + 1).toBe(covers);
    });

    await back.click();
    expect(document.querySelector("[data-galaxy-chat-dock]")).toBeNull();
    expect(box(board()).width).toBe(width);
    expect(JSON.parse(localStorage.getItem("swarm-galaxy:chat-drafts:v1")!).state.text).toEqual({
      "environment-render:harbor": "Unsent on the laptop",
    });

    // The board's CHAT tab reopens it.
    galaxy.openChat();
    await expect.element(message).toHaveValue("Unsent on the laptop");
    (message.element() as HTMLTextAreaElement).focus();
    await userEvent.keyboard(" today");
    await expect.element(message).toHaveValue("Unsent on the laptop today");
    await send.click();
    await vi.waitFor(() =>
      expect(JSON.stringify(dispatchedCommands())).toContain("Unsent on the laptop today"),
    );
    await expect.element(message).toHaveValue("");
  },
);
