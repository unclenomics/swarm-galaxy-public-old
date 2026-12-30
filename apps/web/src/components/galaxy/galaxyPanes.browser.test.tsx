import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import * as primaryAuth from "~/environments/primary/auth";
import {
  announceThread,
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { privateFormChat } from "../../../test/needsYouExamples";
import { openApp } from "../../../test/openApp";
import { subscribeDraftThreadPromotion, useComposerDraftStore } from "../../composerDraftStore";
import { startWorkspaceFocus } from "../../lib/workspaceFocus";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadShells } from "../../state/threads";
import { startMainAppLocationTracking } from "../sidebar/mainAppLocation";
import { useGalaxyPaneStore } from "./galaxyPaneStore";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the sign-in gate asks a web server no test has; everything after it is the app's own
vi.mock("~/environments/primary/auth", { spy: true });
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the board is another web page, which these tests show blank
vi.mock("~/state/galaxy", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useGalaxyBoardAddress: () => ({ status: "ready", url: "about:blank" }),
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
const chats = NAMES.map((name) => threadWithHistory(name, 4));

function forgetLastTest() {
  localStorage.clear();
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  useGalaxyPaneStore.setState({
    panes: [],
    layout: 1,
    activeId: null,
    fullId: null,
    used: [],
    closed: [],
  });
}

async function openChats(
  path: string,
  width: number,
  height: number,
  more: ReadonlyArray<FakeThread> = [],
) {
  forgetLastTest();
  await using stack = new AsyncDisposableStack();
  stack.use(
    installFakeEnvironment([...chats, ...more], { galaxyBoard: true, acceptCommands: true }),
  );
  stack.use(
    vi
      .spyOn(primaryAuth, "resolveInitialServerAuthGateState")
      .mockResolvedValue({ status: "authenticated" }),
  );
  // Reads the app shares between chats: one left unanswered would hold up a later test's send.
  stack.use(
    answerRpc(WS_METHODS.projectsReadFile, () =>
      Effect.succeed({ relativePath: "t3.json", contents: "{}", byteLength: 2, truncated: false }),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.vcsListRefs, () =>
      Effect.succeed({
        refs: [],
        isRepo: true,
        hasPrimaryRemote: false,
        nextCursor: null,
        totalCount: 0,
      }),
    ),
  );
  stack.use(answerRpc(WS_METHODS.workspaceLayoutCommands, () => Effect.succeed({ commands: [] })));
  await page.viewport(width, height);
  const screen = stack.use(await openApp(path));
  stack.defer(startMainAppLocationTracking(screen.router));
  stack.defer(startWorkspaceFocus(screen.router));
  stack.defer(
    subscribeDraftThreadPromotion({
      registry: appAtomRegistry,
      threadRefsAtom: environmentThreadShells.threadRefsAtom,
      threadShellAtom: environmentThreadShells.quietThreadShellAtom,
    }),
  );
  return { screen, app: stack.move() };
}

/** Waits as long as a busy computer may need. */
const until = <T,>(check: () => T) => vi.waitFor(check, { timeout: 10_000 });

const pathOf = (name: string) => `/environment-render/${name}`;

const panes = () =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-galaxy-pane]")).toSorted(
    (a, b) => Number(a.style.order) - Number(b.style.order),
  );
const titles = () =>
  panes().map((pane) => pane.querySelector("[data-galaxy-pane-title]")!.textContent);
const activeTitle = () =>
  document.querySelector("[data-galaxy-pane][data-active] [data-galaxy-pane-title]")?.textContent;
const paneOf = (name: string) =>
  panes().find((pane) => pane.textContent.includes(`Thread ${name}`))!;
const messageBox = (name: string) =>
  paneOf(name).querySelector<HTMLElement>("[data-chat-composer-form] [contenteditable]")!;
const board = () => document.querySelector("iframe[data-galaxy-board-frame]");

it("keeps the address, the keyboard and unsent text with the chat in use", async () => {
  const { screen, app } = await openChats(pathOf("harbor"), 1600, 900);
  await using _app = app;
  const { router } = screen;
  await until(() => expect(messageBox("harbor")).toBeTruthy());
  const boardFrame = board();
  expect(boardFrame).not.toBeNull();
  await screen.getByRole("button", { name: "Use the whole window for chats" }).click();

  // A link opens its chat beside the one you are reading.
  await router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make("forest") },
  });
  await until(() => expect(titles()).toEqual(["Thread harbor", "Thread forest"]));
  expect(activeTitle()).toBe("Thread forest");
  await until(() => expect(messageBox("forest").contains(document.activeElement)).toBe(true));
  await userEvent.keyboard("for the forest");

  const entries = router.history.length;
  await userEvent.click(messageBox("harbor"));
  await until(() => expect(router.state.location.pathname).toBe(pathOf("harbor")));
  expect(router.history.length).toBe(entries);
  await userEvent.keyboard("for the harbor");
  expect(messageBox("harbor").textContent).toBe("for the harbor");
  expect(messageBox("forest").textContent).toBe("for the forest");

  // Alt and a number, then typing without clicking the box.
  await userEvent.keyboard("{Alt>}2{/Alt}");
  await until(() => expect(router.state.location.pathname).toBe(pathOf("forest")));
  await userEvent.keyboard("!");
  await until(() => expect(messageBox("forest").textContent).toBe("for the forest!"));
  expect(messageBox("harbor").textContent).toBe("for the harbor");

  // Settings opens over the chats and gives them back.
  await router.navigate({ to: "/settings/general" });
  await until(() => expect(document.querySelector("[data-app-modal]")).not.toBeNull());
  expect(panes()).toHaveLength(2);
  await userEvent.keyboard("{Escape}");
  await until(() => expect(router.state.location.pathname).toBe(pathOf("forest")));
  expect(messageBox("harbor").textContent).toBe("for the harbor");

  // The board was there all along.
  await screen.getByRole("button", { name: "Back to board" }).click();
  await until(() => expect(router.state.location.pathname).toBe("/galaxy"));
  await until(() => expect(panes()).toHaveLength(0));
  expect(board()).toBe(boardFrame);
  await router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make("harbor") },
  });
  await until(() => expect(titles()).toEqual(["Thread harbor", "Thread forest"]));
  await until(() => expect(messageBox("harbor").textContent).toBe("for the harbor"));
  expect(board()).toBe(boardFrame);
});

it("shows six chats, makes one full size with its panels and brings the others back", async () => {
  const { screen, app } = await openChats(pathOf("harbor"), 1920, 1080);
  await using _app = app;
  await until(() => expect(messageBox("harbor")).toBeTruthy());
  await screen.getByRole("button", { name: "Use the whole window for chats" }).click();
  await screen.getByRole("button", { name: "Show 6 chats" }).click();
  await until(() => expect(panes()).toHaveLength(6));
  await until(() => {
    for (const name of NAMES) {
      const { left, top, right, bottom } = messageBox(name).getBoundingClientRect();
      const pane = paneOf(name).getBoundingClientRect();
      expect(left).toBeGreaterThan(pane.left);
      expect(top).toBeGreaterThan(pane.top);
      expect(right).toBeLessThan(pane.right);
      expect(bottom).toBeLessThan(pane.bottom);
    }
  });
  const order = titles();
  await userEvent.click(messageBox("forest"));
  await userEvent.keyboard("half a thought");
  const forest = paneOf("forest");
  await userEvent.dblClick(forest.querySelector("[data-galaxy-pane-title]")!);
  await until(() => expect(titles()).toEqual(["Thread forest"]));
  // The same chat grew: nothing about it started over.
  expect(paneOf("forest")).toBe(forest);
  expect(messageBox("forest").textContent).toBe("half a thought");
  await expect.element(screen.getByRole("button", { name: "Toggle right panel" })).toBeVisible();
  await screen.getByRole("button", { name: "Show the other chats" }).click();
  await until(() => expect(titles()).toEqual(order));
  expect(messageBox("forest").textContent).toBe("half a thought");
});

it("puts a new chat into its own pane once it is sent, and brings back a closed one", async () => {
  const launched: string[] = [];
  using _launch = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    (input: { readonly threadId: string }) => {
      launched.push(input.threadId);
      return Effect.succeed({ threadId: input.threadId, sequence: 2 });
    },
  );
  const { screen, app } = await openChats(pathOf("harbor"), 1600, 900);
  await using _app = app;
  const { router } = screen;
  await until(() => expect(messageBox("harbor")).toBeTruthy());
  await screen.getByRole("button", { name: "Use the whole window for chats" }).click();
  await screen.getByRole("button", { name: "Show 2 chats" }).click();
  await until(() => expect(panes()).toHaveLength(2));
  const [, second] = titles();

  // It opens beside the others, and they stay on screen.
  document.querySelector<HTMLElement>("[data-galaxy-header-new-chat]")!.click();
  await until(() => expect(titles().toSorted()).toEqual(["New chat", "Thread harbor", second]));
  const draft = panes().find((pane) => pane.querySelector("[data-new-chat]") !== null);
  const box = () => draft!.querySelector<HTMLElement>("[contenteditable]")!;
  await until(() => expect(box()).toBeTruthy());
  await userEvent.click(box());
  await userEvent.keyboard("Plan the pier");
  await userEvent.keyboard("{Enter}");
  await until(() => expect(launched).toHaveLength(1));
  announceThread(threadWithHistory(launched[0]!, 1));
  await until(() => expect(router.state.location.pathname).toBe(pathOf(launched[0]!)));
  await until(() => expect(panes()).toHaveLength(3));
  expect(draft!.isConnected).toBe(true);
  await until(() => expect(draft!.textContent).toContain("Plan the pier"));

  await userEvent.click(paneOf("harbor").querySelector("[data-galaxy-pane-close]")!);
  await until(() => expect(titles()).not.toContain("Thread harbor"));
  // Closing a chat you were not using leaves you where you are.
  expect(router.state.location.pathname).toBe(pathOf(launched[0]!));
  await userEvent.keyboard("{Control>}{Shift>}t{/Shift}{/Control}");
  await until(() => expect(activeTitle()).toBe("Thread harbor"));

  // Without chats the list stays, ready for the next one.
  for (let left = 3; left > 0; left -= 1) {
    await userEvent.click(panes()[0]!.querySelector("[data-galaxy-pane-close]")!);
    await until(() => expect(panes()).toHaveLength(left - 1));
  }
  await expect.element(screen.getByText("No chat open")).toBeVisible();
  await screen.getByRole("region", { name: "Chats" }).getByText(second!, { exact: true }).click();
  await until(() => expect(titles()).toEqual([second]));

  // A click takes the place of the chat in use, and with Shift the chat goes beside it.
  const list = screen.getByRole("region", { name: "Chats" });
  await list.getByText("Thread harbor", { exact: true }).click();
  await until(() => expect(titles()).toEqual(["Thread harbor"]));
  await list.getByText("Thread garden", { exact: true }).click({ modifiers: ["Shift"] });
  await until(() => expect(titles()).toEqual(["Thread harbor", "Thread garden"]));
});

it("makes room for a dragged chat, swaps two and stacks them on a tall screen", async () => {
  const { screen, app } = await openChats(pathOf("harbor"), 1080, 1920);
  await using _app = app;
  await until(() => expect(messageBox("harbor")).toBeTruthy());

  const drag = (type: string, value: string) => {
    const data = new DataTransfer();
    data.setData(type, value);
    return (target: Element, kind: string) =>
      target.dispatchEvent(
        new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer: data }),
      );
  };
  const chat = drag(
    "application/x-swarm-galaxy-chat",
    JSON.stringify({ environmentId: ENVIRONMENT_ID, threadId: "forest" }),
  );
  chat(paneOf("harbor"), "dragenter");
  await expect.element(screen.getByText("Open beside")).toBeVisible();
  chat(screen.getByText("Open beside").element(), "drop");
  await until(() => expect(titles()).toEqual(["Thread harbor", "Thread forest"]));
  await until(() => {
    const [top, bottom] = panes().map((pane) => pane.getBoundingClientRect());
    expect(bottom!.top).toBeGreaterThanOrEqual(top!.bottom);
  });

  const ids = panes().map((pane) => pane.dataset.galaxyPane!);
  const pane = drag("application/x-swarm-galaxy-pane", ids[0]!);
  pane(paneOf("forest"), "dragenter");
  await until(() => expect(screen.getByText("Swap").all()).toHaveLength(2));
  pane(paneOf("forest").querySelector("[data-galaxy-pane-drop]")!, "drop");
  await until(() => expect(titles()).toEqual(["Thread forest", "Thread harbor"]));

  // A smaller window keeps every chat open and says how many wait.
  await page.viewport(1000, 620);
  await until(() => expect(panes()).toHaveLength(1));
  await screen.getByRole("button", { name: "1 more open" }).click();
  await screen.getByRole("menuitem").click();
  await until(() => expect(panes()).toHaveLength(1));
});

it("stashes only the text of the chat in use, and steps through the chats with F6", async () => {
  const { screen, app } = await openChats(pathOf("harbor"), 1600, 900);
  await using _app = app;
  await until(() => expect(messageBox("harbor")).toBeTruthy());
  await screen.getByRole("button", { name: "Use the whole window for chats" }).click();
  await screen.router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make("forest") },
  });
  await until(() => expect(messageBox("forest").contains(document.activeElement)).toBe(true));
  await userEvent.keyboard("for the forest");
  await userEvent.click(messageBox("harbor"));
  await userEvent.keyboard("for the harbor");
  await userEvent.keyboard("{Control>}s{/Control}");
  await until(() => expect(messageBox("harbor").textContent).toBe(""));
  expect(messageBox("forest").textContent).toBe("for the forest");

  const focusedArea = () =>
    document.activeElement?.closest("[data-galaxy-pane]")?.querySelector("[data-galaxy-pane-title]")
      ?.textContent ??
    document.activeElement?.closest("[data-workspace-area]")?.getAttribute("data-workspace-area");
  for (const area of ["Thread forest", "galaxy", "Thread harbor"]) {
    await userEvent.keyboard("{F6}");
    await until(() => expect(focusedArea()).toBe(area));
  }
});

it.each(["a click", "the keyboard"])(
  "keeps a key in its form when %s goes there from another chat",
  async (how) => {
    const { screen, app } = await openChats(pathOf("harbor"), 1600, 900, [
      privateFormChat("store", "Thread store"),
    ]);
    await using _app = app;
    await until(() => expect(messageBox("harbor")).toBeTruthy());
    await screen.getByRole("button", { name: "Use the whole window for chats" }).click();
    await screen.router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make("store") },
    });
    const field = screen.getByLabelText("PRACTICE_KEY", { exact: true });
    await expect.element(field, { timeout: 10_000 }).toBeVisible();
    await userEvent.click(messageBox("harbor"));
    await until(() => expect(activeTitle()).toBe("Thread harbor"));

    if (how === "a click") await userEvent.click(field);
    else (field.element() as HTMLInputElement).focus();
    await until(() => expect(activeTitle()).toBe("Thread store"));
    await userEvent.keyboard("made-up-example");
    await expect.element(field).toHaveFocus();
    expect((field.element() as HTMLInputElement).value.length).toBe("made-up-example".length);
    for (const name of ["harbor", "store"]) {
      expect(messageBox(name).textContent.includes("made-up")).toBe(false);
    }
  },
);

it("drags the stacked list divider end to end without losing the chat, draft or scroll", async () => {
  const shelf = Array.from({ length: 40 }, (_, index) => threadWithHistory(`shelf${index}`, 1));
  const { screen, app } = await openChats(pathOf("canyon"), 700, 1400, [
    ...shelf,
    threadWithHistory("canyon", 16),
  ]);
  await using _app = app;
  await until(() => expect(messageBox("canyon")).toBeTruthy());

  const split = () => document.querySelector<HTMLElement>("[data-galaxy-list-split]");
  const listRegion = () => document.querySelector<HTMLElement>("[data-galaxy-chat-threads]")!;
  const listViewport = () =>
    listRegion().querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
  const chatRegion = () => document.querySelector<HTMLElement>("[data-galaxy-chat-panes]")!;
  const timeline = () => paneOf("canyon").querySelector<HTMLElement>(".messages-timeline-scroll")!;
  const body = () => document.querySelector<HTMLElement>(".ge-dock-body")!;
  const dragSplit = async (toY: number) => {
    const box = split()!.getBoundingClientRect();
    const x = box.left + box.width / 2;
    await userEvent.pointer([
      { keys: "[MouseLeft>]", coords: { x, y: box.top + box.height / 2 } },
      { coords: { x, y: toY } },
      { keys: "[/MouseLeft]" },
    ]);
  };

  // Narrow window: the chat fills it until the list is shown, then the two stack with a divider.
  expect(split()).toBeNull();
  await screen.getByRole("button", { name: "Show the chat list" }).click();
  await until(() => expect(split()).not.toBeNull());
  expect(split()!.getAttribute("aria-orientation")).toBe("horizontal");
  expect(split()!.className).toContain("cursor-row-resize");
  await until(() => {
    expect(listRegion().getBoundingClientRect().height).toBeGreaterThan(200);
    expect(chatRegion().getBoundingClientRect().height).toBeGreaterThan(200);
  });

  await userEvent.click(messageBox("canyon"));
  await userEvent.keyboard("a draft to keep");
  timeline().scrollTop = 800;
  await until(() => expect(timeline().scrollTop).toBe(800));

  // All the way down: the list takes the whole body, the chat takes no space, and both survive.
  await dragSplit(body().getBoundingClientRect().bottom + 300);
  await until(() => expect(chatRegion().getBoundingClientRect().height).toBe(0));
  expect(listRegion().getBoundingClientRect().height).toBeGreaterThan(
    body().getBoundingClientRect().height - 40,
  );
  expect(split()!.getBoundingClientRect().height).toBeGreaterThan(0);
  expect(messageBox("canyon").textContent).toBe("a draft to keep");
  // The full-height list scrolls on its own; park it mid-list for the round trip.
  listViewport().scrollTop = 0;
  await until(() => expect(listViewport().scrollTop).toBe(0));
  expect(listViewport().scrollHeight).toBeGreaterThan(listViewport().clientHeight);
  listViewport().scrollTop = 200;
  await until(() => expect(listViewport().scrollTop).toBe(200));

  // All the way up: the chat takes the whole body, including the message box, and stays usable.
  await dragSplit(body().getBoundingClientRect().top - 300);
  await until(() => expect(listRegion().getBoundingClientRect().height).toBe(0));
  expect(listViewport().scrollTop).toBe(200);
  expect(chatRegion().getBoundingClientRect().height).toBeGreaterThan(
    body().getBoundingClientRect().height - 40,
  );
  expect(split()!.getBoundingClientRect().height).toBeGreaterThan(0);
  await userEvent.click(messageBox("canyon"));
  await userEvent.keyboard("!");
  expect(messageBox("canyon").textContent).toBe("a draft to keep!");
  expect(activeTitle()).toBe("Thread canyon");

  // Back to a split of your choice: both panes return with their scroll where it was.
  const room = body().getBoundingClientRect().height - split()!.getBoundingClientRect().height;
  await dragSplit(body().getBoundingClientRect().top + room * 0.5);
  await until(() => {
    expect(listRegion().getBoundingClientRect().height).toBeGreaterThan(200);
    expect(chatRegion().getBoundingClientRect().height).toBeGreaterThan(200);
  });
  expect(listViewport().scrollTop).toBe(200);
  expect(timeline().scrollTop).toBe(800);
  expect(messageBox("canyon").textContent).toBe("a draft to keep!");

  // The keyboard moves the divider too.
  split()!.focus();
  const before = listRegion().getBoundingClientRect().height;
  await userEvent.keyboard("{ArrowDown}{ArrowDown}");
  await until(() =>
    expect(listRegion().getBoundingClientRect().height).toBeGreaterThan(before + 10),
  );

  // Laptop size: the dock beside the board stacks the same way.
  await page.viewport(1280, 800);
  await until(() => expect(split()).not.toBeNull());
  await dragSplit(body().getBoundingClientRect().bottom + 300);
  await until(() => expect(chatRegion().getBoundingClientRect().height).toBe(0));
  await dragSplit(body().getBoundingClientRect().top - 300);
  await until(() => expect(listRegion().getBoundingClientRect().height).toBe(0));
  expect(messageBox("canyon").textContent).toBe("a draft to keep!");

  // A wide window keeps the list beside the chats, without the stacked divider.
  await page.viewport(1600, 900);
  await screen.getByRole("button", { name: "Use the whole window for chats" }).click();
  await until(() => expect(split()).toBeNull());
  expect(listRegion().getBoundingClientRect().width).toBeGreaterThan(200);
});

it("places sidebar chats in numbered slots as the layout changes", async () => {
  const { screen, app } = await openChats(pathOf("harbor"), 1920, 1080, [
    {
      ...threadWithHistory("finished", 1),
      shell: {
        settledOverride: "settled",
        settledAt: DateTime.makeUnsafe("2026-03-18T19:12:28.000Z"),
      },
    },
  ]);
  await using _app = app;
  await until(() => expect(messageBox("harbor")).toBeTruthy());

  (
    screen
      .getByRole("button", { name: "Use the whole window for chats" })
      .element() as HTMLButtonElement
  ).click();
  const list = screen.getByRole("region", { name: "Chats" });
  const row = (name: string) => list.getByText(`Thread ${name}`, { exact: true });
  const slots = () =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('button[aria-label^="Open as chat "]'));
  await userEvent.click(messageBox("harbor"));
  await userEvent.keyboard("unsent");
  for (const count of [4, 6, 4, 3, 2, 1]) {
    await screen
      .getByRole("button", { name: count === 1 ? "Show one chat" : `Show ${count} chats` })
      .click();
    await until(() => expect(panes()).toHaveLength(count));
    await row("forest").hover();
    await row("harbor").hover();
    await until(() =>
      expect(slots().map((b) => b.textContent)).toEqual(
        Array.from({ length: count }, (_, i) => String(i + 1)),
      ),
    );
    const number = count === 4 ? 3 : count;
    const button = slots()[number - 1]!;
    await userEvent.hover(button);

    await userEvent.click(button);
    await until(() => expect(titles()[number - 1]).toBe("Thread harbor"));
    expect(panes()[number - 1]!.getAttribute("aria-label")).toBe(`Chat ${number}`);
    expect(messageBox("harbor").textContent).toBe("unsent");
  }
  const settled = document.querySelector<HTMLElement>(
    '[data-galaxy-chat-section="settled"] button[aria-expanded="false"]',
  );
  if (settled) await userEvent.click(settled);
  await row("finished").hover();
  await userEvent.click(slots()[0]!);
  await until(() => expect(activeTitle()).toBe("Thread finished"));
  await row("forest").click();
  await until(() => expect(activeTitle()).toBe("Thread forest"));
  await row("finished").click();
  await until(() => expect(activeTitle()).toBe("Thread finished"));
});
