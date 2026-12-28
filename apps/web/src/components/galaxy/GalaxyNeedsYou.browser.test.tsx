import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { CommandId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
  OrchestrationV2DispatchCommandError,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { SecretRequestError } from "@t3tools/contracts/secretRequest";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { useEffect, useRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import {
  announceThread,
  answerRpc,
  CODEX_PROVIDER,
  dispatchedCommands,
  type FakeDriver,
  type FakeThread,
  installFakeEnvironment,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import {
  CARD_EXAMPLES,
  MORE_EXAMPLES,
  minutesFromNow,
  oneChoice,
  OTHER_EXAMPLES,
  planChat,
  privateFormChat,
  questionChat,
  REASON_EXAMPLES,
  REQUEST_EXAMPLES,
  workingAgain,
} from "../../../test/needsYouExamples";
import { render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { SidebarProvider } from "../ui/sidebar";
import { GalaxyNeedsYou, NeedsYouButton } from "./GalaxyNeedsYou";
import { OtherRequest } from "./GalaxyNeedsYouOthers";
import { receiveNeedsYouBoardMessage } from "./galaxyNeedsYouBoard";
import { RUNTIME_REQUEST_ROLES, TURN_ITEM_ROLES } from "./galaxyRequestPolicy";
import { isTrustedGalaxyFrameEvent } from "./galaxyShell";
import { openNeedsYou, useNeedsYouList } from "./needsYouState";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the socket is the only fake layer, and everything above it is the app's own
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

/** Made up, and only ever typed into a hidden field. */
const PRACTICE_KEY = "practice-only-0001";

interface BoardWindow extends Window {
  /** What the app sent to the board. */
  readonly got: Array<Record<string, unknown>>;
}

/** A board that only talks: it says it is there and keeps what it gets. */
const BOARD = URL.createObjectURL(
  new Blob(
    [
      `<!doctype html><title>board</title><script>
        window.got = [];
        addEventListener("message", (event) => window.got.push(event.data));
        parent.postMessage({ type: "sg-needs-you-support" }, "*");
      </script>`,
    ],
    { type: "text/html" },
  ),
);

function Page({ opened }: { readonly opened: ScopedThreadRef[] }) {
  const board = useRef<HTMLIFrameElement | null>(null);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!isTrustedGalaxyFrameEvent(event, board.current, window.location.href)) return;
      receiveNeedsYouBoardMessage(
        event.data,
        board.current,
        () => useNeedsYouList.getState().setOpen(true),
        () => undefined,
      );
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
  return (
    <AppAtomRegistryProvider>
      <SharedTooltipProvider>
        <SidebarProvider>
          <div className="relative flex h-dvh w-dvw flex-col bg-background">
            <div className="dark flex h-10 justify-end bg-background p-1">
              <NeedsYouButton />
            </div>
            <iframe
              ref={board}
              title="board"
              src={BOARD}
              className="flex-1"
              // oxlint-disable-next-line react/iframe-missing-sandbox -- the page gives its board the same rights
              sandbox="allow-scripts allow-same-origin"
            />
            <GalaxyNeedsYou side="right" onOpenChat={(ref) => opened.push(ref)} />
          </div>
          <ConfirmDialogHost />
        </SidebarProvider>
      </SharedTooltipProvider>
    </AppAtomRegistryProvider>
  );
}

/** The board counts in seconds. */
const boardTime = (minutes: number) => DateTime.toEpochMillis(minutesFromNow(minutes)) / 1_000;
const opened = { timeout: 15_000 };
const until = <T,>(check: () => T) => vi.waitFor(check, opened);
const cards = () => [...document.querySelectorAll<HTMLElement>("[data-needs-you-card]")];
const cardOf = (chat: FakeThread) =>
  document.querySelector<HTMLElement>(`[data-needs-you-card$="${CSS.escape(chat.id)}"]`);
const inCard = (chat: FakeThread) => page.elementLocator(cardOf(chat)!);
const shownCount = () =>
  document.querySelector<HTMLElement>("[data-needs-you-button] [data-needs-you-count]")!.dataset
    .needsYouCount;
const board = () =>
  document.querySelector<HTMLIFrameElement>("iframe[title='board']")!.contentWindow as BoardWindow;
const fromBoard = (message: Record<string, unknown>) =>
  board().parent.dispatchEvent(
    new MessageEvent("message", {
      data: message,
      origin: window.location.origin,
      source: board(),
    }),
  );
const open = () => useNeedsYouList.getState().setOpen(true);

async function showPage(chats: ReadonlyArray<FakeThread>, isOpen = true) {
  await page.viewport(1280, 800);
  localStorage.clear();
  const stack = new AsyncDisposableStack();
  stack.use(
    installFakeEnvironment(chats, {
      acceptCommands: true,
      providers: [CODEX_PROVIDER],
      capabilities: { peerLinks: true, threadForceStop: true },
    }),
  );
  useNeedsYouList.getState().setOpen(isOpen);
  stack.defer(() => useNeedsYouList.getState().setOpen(false));
  const openedChats: ScopedThreadRef[] = [];
  const screen = stack.use(await render(<Page opened={openedChats} />));
  return { screen, openedChats, [Symbol.asyncDispose]: () => stack.disposeAsync() };
}

const CANNOT_DRAW = "This app does not know this kind of request.";

it("has a card with something to press for every request an agent can send", async () => {
  // The protocol's own lists, read as the app runs: a kind nobody has drawn ends this test.
  const kinds = OrchestrationV2RuntimeRequest.fields.kind.members.flatMap((kind) => [
    ...kind.literals,
  ]);
  expect(Object.keys(RUNTIME_REQUEST_ROLES).toSorted()).toEqual(kinds.toSorted());
  const rows = OrchestrationV2TurnItem.members.map((row) => row.fields.type.literal);
  expect(Object.keys(TURN_ITEM_ROLES).toSorted()).toEqual([...new Set(rows)].toSorted());

  const { newerServer, ...known } = MORE_EXAMPLES;
  const drawn: ReadonlyArray<FakeThread> = [
    ...Object.values(REQUEST_EXAMPLES),
    ...Object.values(CARD_EXAMPLES),
    ...Object.values(REASON_EXAMPLES),
    ...Object.values(known),
  ];
  await using _page = await showPage([...drawn, newerServer]);
  await until(() => expect(cards()).toHaveLength(drawn.length + 1));
  expect(shownCount()).toBe(String(drawn.length + 1));
  for (const chat of drawn) {
    await until(() => {
      const card = cardOf(chat)!;
      const controls = card.querySelectorAll(
        ":is(button, input, textarea, a[href]):not(h3 *):not(:disabled)",
      );
      expect(controls.length, chat.title).toBeGreaterThan(0);
      expect(card.textContent, chat.title).not.toContain(CANNOT_DRAW);
    });
  }
  await until(() => expect(cardOf(newerServer)!.textContent).toContain(CANNOT_DRAW));
  expect(cardOf(newerServer)!.querySelectorAll("[data-needs-you-ask]")).toHaveLength(1);
});

it("has a card for everything that waits outside a chat", async () => {
  using _environment = installFakeEnvironment([]);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <SharedTooltipProvider>
        {Object.values(OTHER_EXAMPLES).map((entry) => (
          <div key={entry.key} data-example={entry.type}>
            <OtherRequest entry={entry} hasNext={false} />
          </div>
        ))}
      </SharedTooltipProvider>
    </AppAtomRegistryProvider>,
  );
  for (const type of Object.keys(OTHER_EXAMPLES)) {
    const example = document.querySelector(`[data-example="${type}"]`)!;
    expect(example.textContent, type).not.toBe("");
    const answersHere = example.querySelector("button, a[href]") !== null;
    const elsewhere = example.textContent!.includes("Answer it in the window that is open.");
    expect(answersHere !== elsewhere, type).toBe(true);
  }
});

it("counts a new question on the board, and answers it without opening the chat", async () => {
  const quiet = threadWithHistory("asks-later", 1);
  await using app = await showPage([quiet], false);
  await until(() => expect(shownCount()).toBe("0"));
  await until(() => expect(board().got).toContainEqual({ type: "sg-needs-you-count", count: 0 }));

  const asking = questionChat("asks-later", "Pick a colour", [oneChoice]);
  announceThread(asking);
  await until(() => expect(board().got.at(-1)).toEqual({ type: "sg-needs-you-count", count: 1 }));
  expect(shownCount()).toBe("1");

  fromBoard({ type: "sg-needs-you-open" });
  await until(() => expect(cardOf(asking)).not.toBeNull());
  await userEvent.click(inCard(asking).getByRole("button", { name: "Orange" }));
  await until(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "runtime-request.respond",
        threadId: asking.id,
        answers: { colour: "Orange" },
      }),
    ),
  );
  await expect.element(inCard(asking).getByText(/^Sent\. Waiting/)).toBeVisible();

  announceThread(workingAgain(asking));
  await until(() => expect(cards()).toHaveLength(0));
  await expect.element(page.getByText("Nothing waits for you.")).toBeVisible();
  await until(() => expect(board().got.at(-1)).toEqual({ type: "sg-needs-you-count", count: 0 }));
  expect(app.openedChats).toEqual([]);
});

it("goes on to the next one after an answer", async () => {
  const first = questionChat("first", "First", [{ ...oneChoice, options: [] }], 9);
  const second = questionChat("second", "Second", [{ ...oneChoice, options: [] }], 3);
  await using _page = await showPage([second, first]);
  await until(() =>
    expect(cards().map((card) => card.querySelector("h3")!.textContent)).toEqual([
      "First",
      "Second",
    ]),
  );
  const field = inCard(first).getByRole("textbox");
  await expect.element(field, opened).toBeEnabled();
  await userEvent.fill(field, "Green");
  await userEvent.click(inCard(first).getByRole("button", { name: "Answer and go to next" }));
  await until(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ threadId: first.id, answers: { colour: "Green" } }),
    ),
  );
  announceThread(workingAgain(first));
  await until(() => expect(cardOf(first)).toBeNull());
  await expect.element(inCard(second).getByRole("textbox")).toHaveFocus();
});

it("does not answer the next card with the press that answered this one", async () => {
  const first = questionChat("press-1", "First", [oneChoice], 9);
  const second = questionChat("press-2", "Second", [oneChoice], 3);
  await using _page = await showPage([first, second]);
  await until(() => expect(cards()).toHaveLength(2));
  const blue = inCard(first).getByRole("button", { name: "Blue" });
  await expect.element(blue, opened).toBeEnabled();
  (blue.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await until(() => expect(dispatchedCommands()).toHaveLength(1));
  announceThread(workingAgain(first));
  await until(() => expect(cardOf(first)).toBeNull());
  const next = inCard(second).getByRole("button", { name: "Blue" });
  expect(getComputedStyle(next.element()).pointerEvents).toBe("none");
  await expect.element(next, opened).toBeEnabled();
  await userEvent.keyboard("{Enter}");
  expect(cardOf(second)!.ownerDocument.activeElement).toBe(cardOf(second));
  expect(dispatchedCommands()).toHaveLength(1);
});

it("keeps the rest of a key out of the next request when its form closes while it is typed", async () => {
  const form = privateFormChat("closing-form", "Publish to the store", 9);
  const next = questionChat("next-question", "Say why", [{ ...oneChoice, options: [] }], 3);
  await using _page = await showPage([form, next]);
  await until(() => expect(cards()).toHaveLength(2));
  const field = inCard(form).getByLabelText("PRACTICE_KEY");
  await expect.element(field, opened).toBeEnabled();
  await expect.element(inCard(next).getByRole("textbox"), opened).toBeEnabled();
  await userEvent.click(field);
  await userEvent.keyboard(PRACTICE_KEY.slice(0, 6));

  // It expires, or is answered on another computer.
  announceThread(workingAgain(form));
  await until(() => expect(cardOf(form)).toBeNull());
  const reachedPage: string[] = [];
  const onKey = (event: KeyboardEvent) => reachedPage.push(event.key);
  document.addEventListener("keydown", onKey);
  await userEvent.keyboard(`${PRACTICE_KEY.slice(6)}{Enter}`);
  document.removeEventListener("keydown", onKey);

  const answer = inCard(next).getByRole("textbox").element() as HTMLTextAreaElement;
  expect(answer.value.length).toBe(0);
  expect(document.activeElement).toBe(cardOf(next));
  // With this mark the composer of an open chat does not take the keys either.
  expect(document.activeElement!.hasAttribute("data-keybinding-capture")).toBe(true);
  expect(reachedPage.length).toBe(0);
  expect(dispatchedCommands()).toEqual([]);

  // A field the user goes to takes what they type, and the chats have their keys back.
  await userEvent.click(inCard(next).getByRole("textbox"));
  await userEvent.keyboard("Because");
  expect(answer.value).toBe("Because");
  expect(document.querySelector("[data-needs-you-list] [data-keybinding-capture]")).toBeNull();
});

it("keeps the rest of a key out of what the same chat asks next", async () => {
  const form = privateFormChat("one-chat", "Publish to the store", 9);
  await using _page = await showPage([form]);
  await until(() => expect(cardOf(form)).not.toBeNull());
  const field = inCard(form).getByLabelText("PRACTICE_KEY");
  await expect.element(field, opened).toBeEnabled();
  await userEvent.click(field);
  await userEvent.keyboard(PRACTICE_KEY.slice(0, 6));
  announceThread(questionChat("one-chat", "Publish to the store", [{ ...oneChoice, options: [] }]));
  const answer = inCard(form).getByRole("textbox", { name: /Which colour/ });
  await expect.element(answer, opened).toBeEnabled();
  await userEvent.keyboard(`${PRACTICE_KEY.slice(6)}{Enter}`);
  expect((answer.element() as HTMLTextAreaElement).value.length).toBe(0);
  expect(document.activeElement).toBe(cardOf(form));
  expect(dispatchedCommands()).toEqual([]);
});

it("does not move the list to another window while it holds something typed", async () => {
  const chat = questionChat("two-windows", "Say why", [{ ...oneChoice, options: [] }]);
  await using _page = await showPage([chat]);
  await until(() => expect(cardOf(chat)).not.toBeNull());
  const field = inCard(chat).getByRole("textbox");
  await expect.element(field, opened).toBeEnabled();
  await userEvent.fill(field, "Because");
  for (const place of ["window", "window:second"] as const) {
    (document.activeElement as HTMLElement).blur();
    expect(openNeedsYou(place)).toBe("elsewhere");
    await expect.element(field).toHaveValue("Because");
    await expect.element(field).toHaveFocus();
    expect(useNeedsYouList.getState()).toMatchObject({ open: true, place: "page" });
  }
  await userEvent.clear(field);
  expect(openNeedsYou("window:second")).toBe("here");
  expect(useNeedsYouList.getState()).toMatchObject({ open: true, place: "window:second" });
  await until(() => expect(cards()).toHaveLength(0));
});

it("asks before 'I did it' closes a private form, and can let the message wait", async () => {
  const form = privateFormChat("form-and-work", "Install it on the phone");
  const chat: FakeThread = {
    ...form,
    shell: { ...form.shell, ...REASON_EXAMPLES.action.shell },
  };
  await using _page = await showPage([chat]);
  await until(() => expect(cardOf(chat)).not.toBeNull());
  const field = inCard(chat).getByLabelText("PRACTICE_KEY");
  await expect.element(field, opened).toBeEnabled();
  await userEvent.fill(field, PRACTICE_KEY);
  const done = inCard(chat).getByRole("button", { name: "I did it" });
  await userEvent.click(done);
  const keep = page.getByRole("button", { name: "Keep the form" });
  await expect.element(keep).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(done, opened).toBeEnabled();
  expect(dispatchedCommands()).toEqual([]);
  expect((field.element() as HTMLInputElement).value.length).toBe(PRACTICE_KEY.length);

  await userEvent.click(done);
  await userEvent.click(keep);
  await until(() => expect(dispatchedCommands()).toHaveLength(1));
  expect(dispatchedCommands()[0]).toMatchObject({
    type: "message.dispatch",
    dispatchMode: { type: "queue_after_active" },
  });
  expect((field.element() as HTMLInputElement).value.length).toBe(PRACTICE_KEY.length);
});

it("starts a plan once, however often it is pressed after a lost reply", async () => {
  const chat = planChat("lost-reply", "Tidy the toolbar");
  await using _page = await showPage([chat]);
  const starts: Array<{ readonly commandId: string; readonly messageId: string }> = [];
  const replies = [
    // The reply got lost, twice. Then the server says no, and at last yes.
    () => Effect.die("The connection closed"),
    () => Effect.die("The connection closed"),
    (commandId: CommandId) =>
      Effect.fail(
        new OrchestrationV2DispatchCommandError({
          commandId,
          commandType: "message.dispatch",
          message: "Not now",
        }),
      ),
    () => Effect.succeed({ sequence: 1 }),
  ];
  using _server = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
    (command: OrchestrationV2Command) => {
      if (command.type !== "message.dispatch") return Effect.succeed({ sequence: 1 });
      starts.push({ commandId: command.commandId, messageId: command.messageId });
      return replies[starts.length - 1]!(command.commandId);
    },
  );
  const press = async (times: number) => {
    await until(() => expect(cardOf(chat)).not.toBeNull());
    const start = inCard(chat).getByRole("button", { name: "Start the work" });
    await expect.element(start, opened).toBeEnabled();
    await userEvent.click(start);
    await until(() => expect(starts).toHaveLength(times));
  };
  await press(1);
  await expect.element(inCard(chat).getByRole("alert"), opened).toBeVisible();
  // Also after the list was closed in between.
  useNeedsYouList.getState().setOpen(false);
  await until(() => expect(cards()).toHaveLength(0));
  open();
  await press(2);
  expect(starts[1]).toEqual(starts[0]);
  await press(3);
  expect(starts[2]).toEqual(starts[0]);
  // The server would refuse the same command for good, so after a no it is a new one.
  await press(4);
  expect(starts[3]!.commandId).not.toBe(starts[0]!.commandId);
  expect(starts[3]!.messageId).not.toBe(starts[0]!.messageId);
});

it("does not answer a workflow question that was asked again since", async () => {
  const entry = OTHER_EXAMPLES["workflow-question"];
  using _environment = installFakeEnvironment([]);
  const answers: unknown[] = [];
  using _server = answerRpc(WS_METHODS.workflowsAnswer, (input: unknown) => {
    answers.push(input);
    return Effect.void;
  });
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <SharedTooltipProvider>
        <OtherRequest entry={entry} hasNext={false} />
      </SharedTooltipProvider>
    </AppAtomRegistryProvider>,
  );
  const yes = page.getByRole("button", { name: "Yes" });
  await expect.element(yes, opened).toBeEnabled();
  await userEvent.click(yes);
  await expect.element(page.getByRole("alert")).toBeVisible();
  expect(answers).toEqual([]);
});

it("says how many options can be chosen", async () => {
  const chat = questionChat("limited", "Plan the release", [
    { ...oneChoice, multiSelect: true, minSelections: 1, maxSelections: 1 },
  ]);
  await using _page = await showPage([chat]);
  await until(() => expect(cardOf(chat)).not.toBeNull());
  await expect
    .element(inCard(chat).getByText("Choose at least 1. Choose at most 1."), opened)
    .toBeVisible();
});

it("approves a command", async () => {
  const chat = REQUEST_EXAMPLES.command;
  await using _page = await showPage([chat]);
  await until(() => expect(cardOf(chat)).not.toBeNull());
  await expect.element(inCard(chat).getByText("rm -r build"), opened).toBeVisible();
  await userEvent.click(inCard(chat).getByRole("button", { name: "Approve" }));
  await until(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "runtime-request.respond",
        threadId: chat.id,
        decision: "accept",
      }),
    ),
  );
});

it("starts the work on a plan: back to normal mode, then the go-ahead", async () => {
  const chat = planChat("start-plan", "Tidy the toolbar");
  await using app = await showPage([chat]);
  await until(() => expect(cardOf(chat)).not.toBeNull());
  await expect.element(inCard(chat).getByText("Move the save button"), opened).toBeVisible();
  await userEvent.click(inCard(chat).getByRole("button", { name: "Start the work" }));
  await until(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "message.dispatch", threadId: chat.id }),
    ),
  );
  const commands = dispatchedCommands();
  const mode = commands.findIndex((command) => command.type === "thread.interaction-mode.set");
  const go = commands.findIndex((command) => command.type === "message.dispatch");
  expect(commands[mode]).toMatchObject({ interactionMode: "default" });
  expect(mode).toBeLessThan(go);
  expect(JSON.stringify(commands[go])).toContain("start-plan-plan");

  expect(app.openedChats).toEqual([]);
});

it("opens the chat to ask for changes to a plan", async () => {
  const chat = planChat("change-plan", "Tidy the toolbar");
  await using app = await showPage([chat]);
  await until(() => expect(cardOf(chat)).not.toBeNull());
  await userEvent.click(inCard(chat).getByRole("button", { name: "Ask for changes" }));
  expect(app.openedChats.map((ref) => ref.threadId)).toEqual([chat.id]);
  expect(dispatchedCommands()).toEqual([]);
});

it("shows a helper's question under the chat it works for", async () => {
  const parent: FakeThread = {
    ...threadWithHistory("parent", 1),
    title: "Build the shop",
    // Woken by the question, it left the answer to the user.
    shell: { latestRunRequestedAt: minutesFromNow(-2), latestRunCompletedAt: minutesFromNow(-1) },
  };
  const helper = questionChat("helper", "Check the prices", [oneChoice], 5, {
    providerSubagentOf: parent.id,
    // Started by the app for its agent. One the provider runs by itself asks in its parent.
    shell: { creationSource: "mcp" },
  });
  await using _page = await showPage([parent, helper]);
  await until(() => expect(cards()).toHaveLength(1));
  const [card] = cards();
  expect(card!.querySelector("h3")!.textContent).toBe("Build the shop");
  expect(card!.textContent).toContain("Asked by its helper: Check the prices");
  await expect.element(inCard(helper).getByRole("button", { name: "Blue" }), opened).toBeEnabled();
});

it("puts what closes soonest first, whatever has waited longest", async () => {
  const old = questionChat("old", "Old question", [oneChoice], 90);
  const form = privateFormChat("form", "Private form", 9);
  await using _page = await showPage([old, form]);
  const titles = () => cards().map((card) => card.querySelector("h3")!.textContent);
  await until(() => expect(titles()).toEqual(["Private form", "Old question"]));
  expect(cardOf(form)!.querySelector("header")!.textContent).toMatch(/closes in [89]:\d\d/);

  // The board's question has less time left than the form.
  fromBoard({
    type: "sg-worker-questions",
    now: boardTime(0),
    questions: [{ task: "AB-12", token: "t", ask: "Which?", deadline: boardTime(4) }],
  });
  await until(() => expect(titles()).toEqual(["AB-12", "Private form", "Old question"]));
  expect(shownCount()).toBe("3");
});

it("brings a worker's question from the board, and the answer back to it", async () => {
  await using _page = await showPage([]);
  await until(() => expect(board()?.got).toBeDefined());
  fromBoard({
    type: "sg-worker-questions",
    now: boardTime(0),
    questions: [
      {
        task: "AB-12",
        token: "token-1",
        ask: "Which music?",
        options: ["The slow one", "The fast one"],
        consequences: ["Ready now", "A day longer"],
        deadline: boardTime(4.8),
      },
    ],
  });
  const answer = page.getByRole("button", { name: "The fast one" });
  await expect.element(answer, opened).toBeVisible();
  await userEvent.click(answer);
  const sent = () => board().got.find((message) => message.type === "sg-worker-answer");
  await until(() =>
    expect(sent()).toMatchObject({
      task: "AB-12",
      token: "token-1",
      answer: "The fast one",
      note: "",
    }),
  );
  // The board could not save it, so the question stays.
  fromBoard({
    type: "sg-worker-answer-result",
    requestId: sent()!.requestId,
    ok: false,
    error: "The worker is gone",
  });
  await expect.element(page.getByRole("alert")).toHaveTextContent("The worker is gone");
  board().got.length = 0;
  await userEvent.click(answer);
  await until(() => expect(sent()).toBeDefined());
  fromBoard({ type: "sg-worker-answer-result", requestId: sent()!.requestId, ok: true });
  await until(() => expect(cards()).toHaveLength(0));
});

it("sends a typed key to the safe store and leaves it nowhere else", async () => {
  const chat = privateFormChat("private", "Publish to the store");
  using _notification = vi.spyOn(window, "Notification");
  const logs = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
    vi.spyOn(console, level),
  );
  await using app = await showPage([chat]);
  const stored: unknown[] = [];
  let fails = true;
  using _store = answerRpc(WS_METHODS.secretsAnswerRequest, (input: unknown) =>
    Effect.suspend(() => {
      stored.push(input);
      return fails
        ? Effect.fail(new SecretRequestError({ reason: "store_failed" }))
        : Effect.succeed({ status: "saved" });
    }),
  );
  await until(() => expect(cardOf(chat)).not.toBeNull());
  const field = inCard(chat).getByLabelText("PRACTICE_KEY");
  await expect.element(field, opened).toHaveAttribute("type", "password");
  await userEvent.fill(field, PRACTICE_KEY);
  await userEvent.keyboard("{Enter}");
  await until(() => expect(stored).toHaveLength(1));
  // It could not be saved, so it is still there to send again.
  await expect.element(inCard(chat).getByRole("alert")).toBeVisible();
  expect((field.element() as HTMLInputElement).value.length).toBe(PRACTICE_KEY.length);
  fails = false;
  await userEvent.click(field);
  await userEvent.keyboard("{Enter}");
  await until(() => expect(stored).toHaveLength(2));

  const holdsKey = (value: unknown) => JSON.stringify(value)?.includes(PRACTICE_KEY) === true;
  expect(holdsKey(stored[1])).toBe(true);
  expect(holdsKey(dispatchedCommands())).toBe(false);
  expect(holdsKey(logs.map((log) => log.mock.calls.map((call) => call.map(String))))).toBe(false);
  expect(holdsKey({ ...localStorage, ...sessionStorage })).toBe(false);
  expect(holdsKey(vi.mocked(window.Notification).mock.calls)).toBe(false);
  expect(holdsKey(board().got)).toBe(false);
  expect(app.screen.container.ownerDocument.body.innerHTML.includes(PRACTICE_KEY)).toBe(false);
  for (const log of logs) log.mockRestore();
});

it("asks before it closes over something typed", async () => {
  const chat = questionChat("typed", "Say why", [{ ...oneChoice, options: [] }]);
  await using _page = await showPage([chat]);
  await until(() => expect(cardOf(chat)).not.toBeNull());
  const field = inCard(chat).getByRole("textbox");
  await expect.element(field, opened).toBeEnabled();
  await userEvent.fill(field, "Because");
  await userEvent.keyboard("{Escape}");
  await userEvent.click(page.getByRole("button", { name: "Keep it open" }));
  await expect.element(field).toHaveValue("Because");
  await userEvent.click(page.getByRole("button", { name: "Close the list" }));
  await userEvent.click(page.getByRole("button", { name: "Close and clear" }));
  await until(() => expect(cards()).toHaveLength(0));
  expect(useNeedsYouList.getState().open).toBe(false);
});

it("opens and closes with its key, and lists what finished unread", async () => {
  const done: FakeThread = {
    ...threadWithHistory("done", 1),
    title: "Finished work",
    shell: { lastVisitedAt: minutesFromNow(-60), latestRunCompletedAt: minutesFromNow(-4) },
  };
  await using app = await showPage([done], false);
  await until(() => expect(shownCount()).toBe("0"));
  await userEvent.keyboard("{Control>}i{/Control}");
  const row = page.getByRole("button", { name: /Finished work/ });
  await expect.element(row, opened).toBeVisible();
  expect(row.element().textContent).toMatch(/Done$/);
  expect(shownCount()).toBe("0");
  await userEvent.click(row);
  expect(app.openedChats.map((ref) => ref.threadId)).toEqual([done.id]);
  await userEvent.keyboard("{Escape}");
  await until(() => expect(useNeedsYouList.getState().open).toBe(false));
  open();
  await expect.element(row).toBeVisible();
});
