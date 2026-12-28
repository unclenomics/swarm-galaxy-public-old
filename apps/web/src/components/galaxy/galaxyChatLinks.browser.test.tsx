import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import * as primaryAuth from "~/environments/primary/auth";
import {
  answerRpc,
  dispatchedCommands,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";
import { useComposerDraftStore } from "../../composerDraftStore";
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

const TICKET_CHAT = "[ge][1QWEN][desktop][1H][AB-012]";
const FAR = EnvironmentId.make("environment-far");
const pier = threadWithHistory("pier", 1);
const chats = [
  {
    ...pier,
    items: pier.items.map((item) =>
      item.type === "assistant_message"
        ? { ...item, text: `It is in [Far shore](t3-thread://v2/${FAR}/shore).` }
        : item,
    ),
  },
  threadWithHistory("harbor", 2),
  threadWithHistory("forest", 2),
  { ...threadWithHistory("tower", 1), title: TICKET_CHAT },
  { ...threadWithHistory("lookout", 1), providerSubagentOf: ThreadId.make("harbor") },
];

async function openChats(path: string, width = 1600, height = 900) {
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
  await using stack = new AsyncDisposableStack();
  stack.use(
    installFakeEnvironment(chats, {
      galaxyBoard: true,
      acceptCommands: true,
      capabilities: { peerLinks: true },
    }),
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
  stack.use(
    answerRpc(WS_METHODS.peerLinksNames, () =>
      Effect.succeed({ links: [{ environmentId: FAR, label: "Far computer" }] }),
    ),
  );
  stack.use(answerRpc(WS_METHODS.workspaceLayoutCommands, () => Effect.succeed({ commands: [] })));
  await page.viewport(width, height);
  const screen = stack.use(await openApp(path));
  stack.defer(startMainAppLocationTracking(screen.router));
  await until(() => expect(panes()).toHaveLength(1));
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
const paneOf = (title: string) => panes()[titles().indexOf(title)]!;
const messageBox = (title: string) =>
  paneOf(title).querySelector<HTMLElement>("[data-chat-composer-form] [contenteditable]")!;
const pasteInto = (title: string, fill: (data: DataTransfer) => void) => {
  const clipboardData = new DataTransfer();
  fill(clipboardData);
  messageBox(title).dispatchEvent(
    new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }),
  );
};
const chipsIn = (container: Element) =>
  Array.from(container.querySelectorAll<HTMLElement>('a[aria-label^="Thread, "]'));

it("puts chats into a message, says what they are doing and opens one beside", async () => {
  const { screen, app } = await openChats(pathOf("harbor"));
  await using _app = app;
  await until(() => expect(messageBox("Thread harbor")).toBeTruthy());

  // Dragged from the list.
  const data = new DataTransfer();
  data.setData(
    "application/x-swarm-galaxy-chat",
    JSON.stringify({ environmentId: ENVIRONMENT_ID, threadId: "forest" }),
  );
  const drag = (target: Element, kind: string) =>
    target.dispatchEvent(
      new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer: data }),
    );
  drag(paneOf("Thread harbor"), "dragenter");
  const zone = screen.getByText("Put in the message");
  await expect.element(zone).toBeVisible();
  drag(zone.element(), "drop");
  await until(() => expect(chipsIn(messageBox("Thread harbor"))).toHaveLength(1));
  expect(titles()).toEqual(["Thread harbor"]);

  // Pasted as a copied link.
  await userEvent.click(messageBox("Thread harbor"));
  await userEvent.keyboard("{Control>}{End}{/Control}");
  pasteInto("Thread harbor", (link) =>
    link.setData("text/plain", `[Thread lookout](t3-thread://v2/${ENVIRONMENT_ID}/lookout)`),
  );
  await until(() => expect(chipsIn(messageBox("Thread harbor"))).toHaveLength(2));

  await userEvent.keyboard("{Enter}");
  await until(() =>
    expect(dispatchedCommands().map(({ type }) => type)).toContain("message.dispatch"),
  );
  await until(() => expect(chipsIn(paneOf("Thread harbor"))).toHaveLength(2));
  const [chip] = chipsIn(paneOf("Thread harbor"));
  expect(chip!.textContent).toContain("Thread forest");
  expect(chip!.querySelector("[data-chat-status]")!.textContent).not.toBe("");
  chip!.click();
  await until(() => expect(titles()).toEqual(["Thread harbor", "Thread forest"]));
  expect(screen.router.state.location.pathname).toBe(pathOf("forest"));
});

it("sends a result to another chat without sending it off, and links to one message", async () => {
  const { screen, app } = await openChats(pathOf("harbor"));
  await using _app = app;
  await until(() => expect(paneOf("Thread harbor").textContent).toContain("Answer 1 for harbor"));
  const sendTo = () =>
    Array.from(document.querySelectorAll<HTMLElement>("[data-galaxy-send-to]")).at(-1)!;
  await until(() => expect(sendTo()).toBeTruthy());
  sendTo().click();
  await screen.getByRole("searchbox", { name: "Find a chat" }).last().fill("forest");
  await userEvent.keyboard("{Enter}");
  await until(() => expect(titles()).toEqual(["Thread harbor", "Thread forest"]));
  await until(() =>
    expect(messageBox("Thread forest").textContent).toContain("Answer 1 for harbor"),
  );
  expect(messageBox("Thread forest").textContent).toContain("From the chat “Thread harbor”");
  expect(dispatchedCommands().map(({ type }) => type)).not.toContain("message.dispatch");

  let copied = "";
  using _clipboard = vi.spyOn(navigator.clipboard, "writeText").mockImplementation((text) => {
    copied = text;
    return Promise.resolve();
  });
  const links = () =>
    Array.from(
      paneOf("Thread harbor").querySelectorAll<HTMLElement>("[data-galaxy-copy-message-link]"),
    );
  // An answer, then one of the user's own messages, which the link goes back to.
  for (const link of [links().at(-1)!, links()[0]!]) {
    copied = "";
    link.click();
    await until(() => expect(copied).toContain("t3-citation://v1/environment-render/harbor/"));
  }
  await userEvent.click(messageBox("Thread forest"));
  pasteInto("Thread forest", (link) => link.setData("text/plain", copied));
  const quote = () =>
    messageBox("Thread forest").querySelector<HTMLElement>("[data-slot=context-chip]");
  await until(() => expect(quote()?.textContent).toContain("harbor: question 0"));
});

it("sends a picture to another chat", async () => {
  const { screen, app } = await openChats(pathOf("harbor"));
  await using _app = app;
  await until(() => expect(messageBox("Thread harbor")).toBeTruthy());
  const canvas = new OffscreenCanvas(40, 30);
  canvas.getContext("2d")!.fillRect(0, 0, 40, 30);
  const picture = new File([await canvas.convertToBlob()], "map.png", { type: "image/png" });
  await userEvent.click(messageBox("Thread harbor"));
  pasteInto("Thread harbor", (data) => data.items.add(picture));
  await screen
    .getByRole("button", { name: /map\.png/ })
    .first()
    .click();
  const dialog = screen.getByRole("dialog");
  await dialog.getByRole("button", { name: "Send to another chat" }).click();
  await screen.getByRole("searchbox", { name: "Find a chat" }).last().fill("forest");
  await userEvent.keyboard("{Enter}");
  await until(() => expect(titles()).toEqual(["Thread harbor", "Thread forest"]));
  await until(() =>
    expect(
      paneOf("Thread forest").querySelector('[data-chat-composer-form] img[alt="map.png"]'),
    ).not.toBeNull(),
  );
  expect(dispatchedCommands().map(({ type }) => type)).not.toContain("message.dispatch");
});

it("reads a chat on a linked computer in a pane", async () => {
  const { screen, app } = await openChats(pathOf("pier"));
  await using _app = app;
  await screen.getByRole("button", { name: "Thread, Far shore" }).click();
  await until(() => expect(titles()).toEqual(["Thread pier", "Far shore"]));
  const far = paneOf("Far shore");
  expect(far.querySelector("[data-galaxy-linked-chat]")).not.toBeNull();
  expect(far.querySelector("[contenteditable]")).toBeNull();
});

it("goes from a chat to its ticket on the board and back", async () => {
  const { screen, app } = await openChats(pathOf("tower"));
  await using _app = app;
  const frame = document.querySelector<HTMLIFrameElement>("iframe[data-galaxy-board-frame]")!;
  const asked: unknown[] = [];
  frame.contentWindow!.addEventListener("message", ({ data }) => asked.push(data));
  await screen.getByRole("button", { name: "Use the whole window for chats" }).click();
  const fromBoard = (data: object) =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame.contentWindow,
        origin: window.location.origin,
        data,
      }),
    );
  fromBoard({ type: "sg-ticket-names", names: { "AB-012": "The flooded cellar" } });
  await until(() => expect(titles()).toEqual(["The flooded cellar"]));
  await screen.getByRole("button", { name: "Open ticket AB-012" }).click();
  await until(() => expect(asked).toContainEqual({ type: "sg-open-ticket", id: "AB-012" }));
  // The board is in view again, beside the chat.
  await until(() => expect(frame.closest("[inert]")).toBeNull());

  fromBoard({
    type: "sg-shell-open",
    target: "thread",
    environmentId: ENVIRONMENT_ID,
    threadId: "forest",
  });
  await until(() => expect(titles()).toEqual(["Thread forest"]));
});

it("lists the relatives of a chat and opens one", async () => {
  const { screen, app } = await openChats(pathOf("lookout"));
  await using _app = app;
  await screen.getByRole("button", { name: "Use the whole window for chats" }).click();
  await screen.getByRole("button", { name: "Related chats" }).click();
  await until(() => expect(document.querySelector("[data-slot=popover-popup]")).not.toBeNull());
  await screen.getByRole("dialog").getByText("Thread harbor").click();
  await until(() => expect(titles()).toContain("Thread harbor"));
});

it("opens Pull requests over the chats and gives the same ones back", async () => {
  const { screen, app } = await openChats(pathOf("harbor"));
  await using _app = app;
  await until(() => expect(messageBox("Thread harbor")).toBeTruthy());
  await userEvent.click(messageBox("Thread harbor"));
  await userEvent.keyboard("half a thought");
  const [pane] = panes();
  const frame = document.querySelector("iframe[data-galaxy-board-frame]");
  screen.router.history.push("/pull-requests");
  const back = screen.getByRole("button", { name: "Back to Swarm Galaxy" });
  await expect.element(back).toBeVisible();
  expect(pane!.isConnected).toBe(true);
  await back.click();
  await until(() => expect(screen.router.state.location.pathname).toBe(pathOf("harbor")));
  expect(panes()).toEqual([pane]);
  expect(messageBox("Thread harbor").textContent).toBe("half a thought");
  expect(document.querySelector("iframe[data-galaxy-board-frame]")).toBe(frame);
});
