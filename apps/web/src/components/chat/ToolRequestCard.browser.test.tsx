import { EventId, MessageId, RuntimeRequestId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { SecretRequestError } from "@t3tools/contracts/secretRequest";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

// The route loads ChatView lazily, and its first transform outlasts a test.
import "~/components/ChatView";
import "~/index.css";
import {
  answerRpc,
  CODEX_PROVIDER,
  dispatchedCommands,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  pushThreadEvent,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";
import { startWorkspaceFocus } from "../../lib/workspaceFocus";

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
const insertText = (text: string) => cdp().send("Input.insertText", { text });
const minutesFromNow = (minutes: number) =>
  DateTime.formatIso(DateTime.addDuration(DateTime.nowUnsafe(), `${minutes} minutes`));

type ItemOf<T extends OrchestrationV2TurnItem["type"]> = Extract<
  OrchestrationV2TurnItem,
  { readonly type: T }
>;
type ItemFields<T extends OrchestrationV2TurnItem["type"]> = Omit<
  ItemOf<T>,
  keyof Omit<ItemOf<"compaction">, "type" | "summary">
>;

/** A thread whose turn is running and waits on `fields`. */
function waitingThread<T extends OrchestrationV2TurnItem["type"]>(
  name: string,
  fields: ItemFields<T>,
  request?: Pick<OrchestrationV2RuntimeRequest, "id" | "kind">,
): { readonly thread: FakeThread; readonly item: ItemOf<T> } {
  const history = threadWithHistory(name, 1);
  const run = { ...history.runs[0]!, status: "running" as const, completedAt: null };
  const { type: _type, ...base } = history.items[1]!;
  const item = {
    ...base,
    id: TurnItemId.make(`${name}-request`),
    ordinal: 9,
    status: "waiting",
    completedAt: null,
    ...fields,
  } as unknown as ItemOf<T>;
  return {
    item,
    thread: {
      ...history,
      runs: [run],
      items: [history.items[0]!, item],
      ...(request === undefined
        ? {}
        : {
            runtimeRequests: [
              {
                ...request,
                nodeId: null,
                providerTurnId: null,
                nativeRequestRef: null,
                status: "pending",
                responseCapability: { type: "live" },
                createdAt: history.runs[0]!.requestedAt,
                resolvedAt: null,
              } as unknown as OrchestrationV2RuntimeRequest,
            ],
          }),
    },
  };
}

const privateForm = (name: string, minutes = 10) =>
  waitingThread<"secret_request">(name, {
    type: "secret_request",
    label: "PRACTICE_KEY",
    reason: "Needed to practise.",
    secretStatus: "pending",
    expiresAt: minutesFromNow(minutes),
    extendableUntil: minutesFromNow(60),
  });

const requestId = RuntimeRequestId.make("practice-request");
const toolForm = (name: string, secret: boolean) =>
  waitingThread<"user_input_request">(
    name,
    {
      type: "user_input_request",
      requestId,
      toolForm: { server: "Practice", message: "A few details for the new project." },
      questions: [
        {
          id: "name",
          header: "Project name",
          question: "A few details for the new project.",
          options: [],
        },
        {
          id: "size",
          header: "Size",
          question: "How many people it is for",
          options: [],
          valueType: "integer",
        },
        {
          id: "public",
          header: "Public",
          question: "A few details for the new project.",
          allowCustomAnswer: false,
          options: [
            { label: "true", description: "Yes", value: "true" },
            { label: "false", description: "No", value: "false" },
          ],
        },
        ...(secret
          ? [
              {
                id: "key",
                header: "Key",
                question: "A few details for the new project.",
                options: [],
                secret: true,
              },
            ]
          : []),
      ],
    },
    { id: requestId, kind: "user_input" },
  );

/** For what the app shows first: it opens a whole chat, which takes longer than a repaint. */
const opened = { timeout: 10_000 };
const card = (name: string) => page.getByRole("form", { name });
const timeLeft = (pattern: RegExp) =>
  vi.waitFor(() => expect(page.getByRole("timer").element().textContent).toMatch(pattern), opened);
const composer = (thread: FakeThread) =>
  page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
const replies = () =>
  dispatchedCommands().filter((command) => command.type === "runtime-request.respond");
const sentMessages = () =>
  dispatchedCommands().filter((command) => command.type === "message.dispatch");

it("sends a tool's form once its fields fit, and declines it", async () => {
  await page.viewport(1000, 900);
  const { thread } = toolForm("tool-form", false);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const form = card("Practice needs some details");
  await expect.element(form, opened).toBeVisible();
  await expect.element(form.getByText("Form from a connected tool")).toBeVisible();
  // The message box stays a message box.
  await expect.element(composer(thread)).toBeVisible();

  await userEvent.fill(form.getByRole("textbox", { name: "Project name" }), "Practice");
  await userEvent.fill(form.getByRole("textbox", { name: "Size" }), "two");
  await userEvent.click(form.getByRole("radio", { name: "Yes" }));
  await userEvent.click(form.getByRole("button", { name: "Send" }));
  await expect.element(form.getByText("Enter a whole number.")).toBeVisible();
  await expect.element(form.getByRole("textbox", { name: "Size" })).toHaveFocus();
  expect(replies()).toEqual([]);

  await userEvent.fill(form.getByRole("textbox", { name: "Size" }), "2");
  await userEvent.click(form.getByRole("button", { name: "Send" }));
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "runtime-request.respond",
        requestId,
        answers: { name: "Practice", size: "2", public: "true" },
      }),
    ),
  );
});

it("declines a tool's form", async () => {
  const { thread } = toolForm("tool-form-decline", false);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await userEvent.click(
    card("Practice needs some details").getByRole("button", { name: "Decline" }),
  );
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "runtime-request.respond",
        requestId,
        decision: "decline",
      }),
    ),
  );
});

it("sends a hidden answer only to the private channel, and keeps it when that fails", async () => {
  const { thread, item } = toolForm("tool-form-secret", true);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  const answers: Array<unknown> = [];
  let fails = true;
  using _answer = answerRpc(WS_METHODS.secretsAnswerRequest, (input: unknown) =>
    Effect.suspend(() => {
      answers.push(input);
      return fails
        ? Effect.fail(new SecretRequestError({ reason: "store_failed" }))
        : Effect.succeed({ status: "saved" });
    }),
  );
  using log = vi.spyOn(console, "error");
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const form = card("Practice needs some details");
  const key = form.getByLabelText("Key", { exact: true });
  await expect.element(key, opened).toHaveAttribute("type", "password");
  await userEvent.fill(form.getByRole("textbox", { name: "Project name" }), "Practice");
  await userEvent.fill(form.getByRole("textbox", { name: "Size" }), "2");
  await userEvent.click(form.getByRole("radio", { name: "No" }));
  await userEvent.fill(key, PRACTICE_KEY);
  await userEvent.click(form.getByRole("button", { name: "Send" }));

  await expect.element(form.getByRole("alert")).toBeVisible();
  expect((key.element() as HTMLInputElement).value.length).toBe(PRACTICE_KEY.length);
  // The button that sent it is not where a corrected key goes.
  await expect.element(key).toHaveFocus();
  fails = false;
  await userEvent.click(form.getByRole("button", { name: "Send" }));
  await vi.waitFor(() => expect(answers).toHaveLength(2));
  expect(answers[1]).toMatchObject({
    threadId: thread.id,
    turnItemId: item.id,
    answer: { type: "question" },
  });
  const holdsKey = (value: unknown) => JSON.stringify(value)?.includes(PRACTICE_KEY) === true;
  expect(holdsKey(answers[1])).toBe(true);
  // Nowhere else: no command, log, stored draft or text on the page.
  expect(holdsKey(dispatchedCommands())).toBe(false);
  expect(holdsKey(log.mock.calls.map((call) => call.map(String)))).toBe(false);
  expect(holdsKey({ ...window.localStorage, ...window.sessionStorage })).toBe(false);
  expect(app.container.innerHTML.includes(PRACTICE_KEY)).toBe(false);
});

it("shows a tool's page by its host and answers the tool when it is opened", async () => {
  const { thread } = waitingThread<"approval_request">(
    "tool-link",
    {
      type: "approval_request",
      requestId,
      requestKind: "mcp-elicitation",
      appName: "Practice",
      prompt: "Connect your account to go on.",
      reason: "https://example.com/connect?step=1",
      link: { url: "https://example.com/connect?step=1" },
    },
    { id: requestId, kind: "mcp-elicitation" },
  );
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  using open = vi.spyOn(window, "open").mockReturnValue(null);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const group = page.getByRole("group", { name: "Practice wants you to open a page" });
  await expect.element(group.getByText("example.com", { exact: true }), opened).toBeVisible();
  const link = group.getByRole("link", { name: "Open page" });
  await expect.element(link).toHaveAttribute("href", "https://example.com/connect?step=1");
  await expect.element(link).toHaveAttribute("target", "_blank");
  expect(replies()).toEqual([]);
  expect(open).not.toHaveBeenCalled();

  // The press must reach the app, but the test must not leave for the page.
  link.element().addEventListener("click", (event) => event.preventDefault());
  await userEvent.click(link);
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "runtime-request.respond",
        requestId,
        decision: "accept",
      }),
    ),
  );
});

it("shows an agent's sign-in with its time left, and declines it", async () => {
  const thread = threadWithHistory("agent-sign-in", 1);
  const action = {
    elicitationId: "login-1",
    url: "https://accounts.example.com/login",
    message: "Continue in your browser.",
    expiresAt: minutesFromNow(10),
  };
  using _environment = installFakeEnvironment([thread], {
    providers: [
      {
        ...CODEX_PROVIDER,
        displayName: "Practice agent",
        auth: { ...CODEX_PROVIDER.auth, action },
      },
    ],
  });
  const declined: Array<unknown> = [];
  using _decline = answerRpc(WS_METHODS.serverDeclineAcpRegistryUrlAuth, (input: unknown) =>
    Effect.sync(() => {
      declined.push(input);
      return { declined: true };
    }),
  );
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const group = page.getByRole("group", { name: "Practice agent needs you to sign in" });
  await expect
    .element(group.getByText("accounts.example.com", { exact: true }), opened)
    .toBeVisible();
  await timeLeft(/^Closes in (10:00|9:\d\d)$/);
  await userEvent.click(group.getByRole("button", { name: "Decline" }));
  await vi.waitFor(() =>
    expect(declined).toEqual([{ instanceId: "codex", elicitationId: "login-1" }]),
  );
});

it("gives a private form more time from the server's own close time", async () => {
  const { thread, item } = privateForm("private-extend");
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  using _extend = answerRpc(WS_METHODS.secretsExtendRequest, () =>
    Effect.sync(() => {
      const expiresAt = item.extendableUntil!;
      pushThreadEvent({
        id: EventId.make("extended"),
        type: "turn-item.updated",
        threadId: thread.id,
        occurredAt: DateTime.nowUnsafe(),
        payload: { ...item, expiresAt },
      } as never);
      return { expiresAt };
    }),
  );
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await timeLeft(/^Closes in (10:00|9:\d\d)$/);
  const input = page.getByLabelText("PRACTICE_KEY", { exact: true });
  await userEvent.fill(input, PRACTICE_KEY);
  await userEvent.click(page.getByRole("button", { name: "Give me longer" }));
  await timeLeft(/^Closes in (1:00:00|59:\d\d)$/);
  // At the server's limit there is nothing more to give.
  await expect
    .element(page.getByRole("button", { name: "Give me longer" }))
    .not.toBeInTheDocument();
  expect((input.element() as HTMLInputElement).value.length).toBe(PRACTICE_KEY.length);
});

it("keeps a typed key in its field when saving fails", async () => {
  const { thread } = privateForm("private-save-fails");
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  using _answer = answerRpc(WS_METHODS.secretsAnswerRequest, () =>
    Effect.fail(new SecretRequestError({ reason: "store_failed" })),
  );
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const input = page.getByLabelText("PRACTICE_KEY", { exact: true });
  await expect.element(input, opened).toHaveAttribute("type", "password");
  await userEvent.fill(input, PRACTICE_KEY);
  await userEvent.click(page.getByRole("button", { name: "Save securely" }));
  await expect.element(page.getByRole("alert")).toBeVisible();
  expect((input.element() as HTMLInputElement).value.length).toBe(PRACTICE_KEY.length);
});

it("asks before a message closes an open private form", async () => {
  await page.viewport(1000, 900);
  const { thread } = privateForm("private-send");
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const input = page.getByLabelText("PRACTICE_KEY", { exact: true });
  await userEvent.fill(input, PRACTICE_KEY);
  await userEvent.click(composer(thread));
  await insertText("One more thing");
  const question = page.getByRole("alertdialog", {
    name: "Send now and close the private form?",
  });

  // Closing the question sends nothing and closes nothing.
  await userEvent.keyboard("{Enter}");
  await expect.element(question).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(question).not.toBeInTheDocument();
  await expect.element(composer(thread)).toHaveTextContent("One more thing");
  expect(sentMessages()).toEqual([]);

  await userEvent.click(composer(thread));
  await userEvent.keyboard("{Enter}");
  await userEvent.click(question.getByRole("button", { name: "Keep the form" }));
  await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
  expect(sentMessages()[0]).toMatchObject({ dispatchMode: { type: "queue_after_active" } });
  expect((input.element() as HTMLInputElement).value.length).toBe(PRACTICE_KEY.length);
});

it("sends at once when the user lets the private form close", async () => {
  await page.viewport(1000, 900);
  const { thread } = privateForm("private-send-now");
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText("Private form", { exact: true }), opened).toBeVisible();
  await userEvent.click(composer(thread));
  await insertText("Never mind");
  await userEvent.keyboard("{Enter}");
  await userEvent.click(page.getByRole("button", { name: "Send now and close the form" }));
  await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
  expect(sentMessages()[0]).not.toMatchObject({ dispatchMode: { type: "queue_after_active" } });
  expect(sentMessages()[0]).toMatchObject({ messageId: expect.any(String) as MessageId });
});

const FIRST_HALF = "made-up-";
const SECOND_HALF = "example";

/** Types half of a key, lets `close` take the form away, and types on as if nothing happened. */
async function typeAcrossClose(
  thread: FakeThread,
  field: ReturnType<typeof page.getByLabelText>,
  close: () => void | Promise<void>,
) {
  await expect.element(field, opened).toBeVisible();
  await userEvent.click(field);
  await userEvent.keyboard(FIRST_HALF);
  expect((field.element() as HTMLInputElement).value.length).toBe(FIRST_HALF.length);
  await close();
  await userEvent.keyboard(SECOND_HALF);
  await userEvent.keyboard("{Enter}");
  const message = composer(thread).element();
  expect(message.contains(document.activeElement)).toBe(false);
  // Someone who looks away for a while and types on is still not led to the message box.
  const now = performance.now.bind(performance);
  using _later = vi.spyOn(performance, "now").mockImplementation(() => now() + 5_000);
  await userEvent.keyboard(SECOND_HALF);
  expect(message.textContent.includes("exam")).toBe(false);
  expect(message.contains(document.activeElement)).toBe(false);
  expect(sentMessages()).toEqual([]);
  // A click shows the user is back.
  await userEvent.click(composer(thread));
  await userEvent.keyboard("Hello");
  await expect.element(composer(thread)).toHaveTextContent("Hello");
  expect(message.textContent.includes("exam")).toBe(false);
}

const closed = (item: OrchestrationV2TurnItem, change: Record<string, unknown>) =>
  pushThreadEvent({
    id: EventId.make(`closed-${item.id}`),
    type: "turn-item.updated",
    threadId: item.threadId,
    occurredAt: DateTime.nowUnsafe(),
    payload: { ...item, status: "completed", completedAt: DateTime.nowUnsafe(), ...change },
  } as never);

it("keeps the rest of a key out of the message box when its form closes under it", async () => {
  await page.viewport(1000, 900);
  const { thread, item } = privateForm("private-cut-off");
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await using stack = new AsyncDisposableStack();
  stack.defer(startWorkspaceFocus(app.router));
  const field = page.getByLabelText("PRACTICE_KEY", { exact: true });
  await typeAcrossClose(thread, field, async () => {
    closed(item, { secretStatus: "cancelled" });
    await vi.waitFor(() => expect(field.query()).toBeNull());
  });
});

it("keeps the rest of a key out of the message box when its time is over", async () => {
  await page.viewport(1000, 900);
  const { thread } = privateForm("private-time-over", 0.12);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await using stack = new AsyncDisposableStack();
  stack.defer(startWorkspaceFocus(app.router));
  const field = page.getByLabelText("PRACTICE_KEY", { exact: true });
  await typeAcrossClose(thread, field, () =>
    vi.waitFor(() => expect((field.element() as HTMLInputElement).disabled).toBe(true), {
      timeout: 15_000,
    }),
  );
  await expect.element(page.getByRole("button", { name: "Save securely" })).toBeDisabled();
});

it("keeps the rest of a tool's key out of the message box when its form closes", async () => {
  await page.viewport(1000, 900);
  const { thread, item } = toolForm("tool-cut-off", true);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await using stack = new AsyncDisposableStack();
  stack.defer(startWorkspaceFocus(app.router));
  const field = page.getByLabelText("Key", { exact: true });
  await typeAcrossClose(thread, field, async () => {
    const [request] = thread.runtimeRequests!;
    pushThreadEvent({
      id: EventId.make("tool-cut-off-resolved"),
      type: "runtime-request.updated",
      threadId: thread.id,
      occurredAt: DateTime.nowUnsafe(),
      payload: { ...request, status: "cancelled", resolvedAt: DateTime.nowUnsafe() },
    } as never);
    closed(item, {});
    await vi.waitFor(() => expect(field.query()).toBeNull());
  });
});

it("leads typing back to the message box after a key is saved", async () => {
  await page.viewport(1000, 900);
  const { thread, item } = privateForm("private-saved");
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  using _answer = answerRpc(WS_METHODS.secretsAnswerRequest, () =>
    Effect.sync(() => closed(item, { secretStatus: "saved" })),
  );
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await using stack = new AsyncDisposableStack();
  stack.defer(startWorkspaceFocus(app.router));
  const field = page.getByLabelText("PRACTICE_KEY", { exact: true });
  await expect.element(field, opened).toBeVisible();
  await userEvent.click(field);
  await userEvent.keyboard(FIRST_HALF);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(field.query()).toBeNull());
  await expect.element(composer(thread)).toHaveFocus();
  await userEvent.keyboard("Thanks");
  await expect.element(composer(thread)).toHaveTextContent("Thanks");
});

function returnToWindow() {
  // The app waits two frames before it answers a window's return.
  using _frames = vi.spyOn(window, "requestAnimationFrame").mockImplementation((run) => {
    run(performance.now());
    return 0;
  });
  window.dispatchEvent(new Event("focus"));
}

it("leaves the message box alone on return from another window after its form closed", async () => {
  await page.viewport(1000, 900);
  const { thread, item } = privateForm("private-other-window");
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await using stack = new AsyncDisposableStack();
  stack.defer(startWorkspaceFocus(app.router));
  const field = page.getByLabelText("PRACTICE_KEY", { exact: true });
  await expect.element(field, opened).toBeVisible();
  await userEvent.click(field);
  window.dispatchEvent(new Event("blur"));
  closed(item, { secretStatus: "cancelled" });
  await vi.waitFor(() => expect(field.query()).toBeNull());
  const now = performance.now.bind(performance);
  using _later = vi.spyOn(performance, "now").mockImplementation(() => now() + 5_000);
  using focus = vi.spyOn(composer(thread).element() as HTMLElement, "focus");
  returnToWindow();
  expect(focus).not.toHaveBeenCalled();
  await userEvent.keyboard(SECOND_HALF);
  expect(composer(thread).element().textContent.includes("exam")).toBe(false);
});

it.each(["with Enter", "with a click"])(
  "keeps the caret in the form when saving a key %s fails",
  async (how) => {
    await page.viewport(1000, 900);
    const { thread } = privateForm(`private-refused-${how.length}`);
    using _environment = installFakeEnvironment([thread], { acceptCommands: true });
    const refusal = Promise.withResolvers<void>();
    using _answer = answerRpc(WS_METHODS.secretsAnswerRequest, () =>
      Effect.promise(() => refusal.promise).pipe(
        Effect.andThen(Effect.fail(new SecretRequestError({ reason: "store_failed" }))),
      ),
    );
    await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
    await using stack = new AsyncDisposableStack();
    stack.defer(startWorkspaceFocus(app.router));
    const field = page.getByLabelText("PRACTICE_KEY", { exact: true });
    await expect.element(field, opened).toBeVisible();
    await userEvent.click(field);
    await userEvent.keyboard(FIRST_HALF);
    if (how === "with Enter") await userEvent.keyboard("{Enter}");
    else await userEvent.click(page.getByRole("button", { name: "Save securely" }));
    await expect.element(field).toBeDisabled();
    // Neither typing nor a trip to another window leads to the message box meanwhile.
    returnToWindow();
    await userEvent.keyboard(SECOND_HALF);
    refusal.resolve();
    await expect.element(page.getByRole("alert")).toBeVisible();
    await expect.element(field).toHaveFocus();
    returnToWindow();
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard(SECOND_HALF);
    expect((field.element() as HTMLInputElement).value.length).toBe(
      FIRST_HALF.length + SECOND_HALF.length,
    );
    expect(composer(thread).element().textContent.includes("exam")).toBe(false);
  },
);
