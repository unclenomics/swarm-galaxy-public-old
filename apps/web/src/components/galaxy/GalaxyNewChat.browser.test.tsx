import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentId,
  ProjectId,
  RuntimeRequestId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2ThreadLaunchInput,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ProjectMutation } from "@t3tools/contracts/project";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import * as primaryAuth from "~/environments/primary/auth";
import {
  announceProject,
  announceThread,
  answerRpc,
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  type FakeDriver,
  type FakeThread,
  installFakeEnvironment,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";
import { subscribeDraftThreadPromotion, useComposerDraftStore } from "../../composerDraftStore";
import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadShells } from "../../state/threads";
import { startMainAppLocationTracking } from "../sidebar/mainAppLocation";
import { useGalaxyPaneStore } from "./galaxyPaneStore";

const BOARD = "https://board.test/pass/";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the sign-in gate asks a web server no test has; everything after it is the app's own
vi.mock("~/environments/primary/auth", { spy: true });
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the board is another web page; its ticket list is answered below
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

const LAPTOP = EnvironmentId.make("environment-laptop");
const NAMES = ["harbor", "forest", "tower", "bridge", "market"] as const;
const REPOSITORY = {
  canonicalKey: "github.com/practice/render",
  locator: {
    source: "git-remote" as const,
    remoteName: "origin",
    remoteUrl: "https://github.com/practice/render.git",
  },
};

interface Launch {
  readonly on: EnvironmentId;
  readonly input: OrchestrationV2ThreadLaunchInput;
}

async function openNewChat(options: { readonly laptop?: boolean; readonly beside?: number } = {}) {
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
    installFakeEnvironment(
      NAMES.map((name) => threadWithHistory(name, 4)),
      {
        galaxyBoard: true,
        acceptCommands: true,
        providers: [CODEX_PROVIDER, CLAUDE_PROVIDER],
        repositoryIdentity: REPOSITORY,
        capabilities: { requiredWorktreeBootstrap: true, issues: true, triage: true },
        scratchWorkspaceRoot: "/workspace/scratch",
      },
    ),
  );
  stack.use(
    vi
      .spyOn(primaryAuth, "resolveInitialServerAuthGateState")
      .mockResolvedValue({ status: "authenticated" }),
  );
  stack.use(
    answerRpc(WS_METHODS.projectsReadFile, () =>
      Effect.succeed({ relativePath: "t3.json", contents: "{}", byteLength: 2, truncated: false }),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.vcsListRefs, () =>
      Effect.succeed({
        refs: [{ name: "dev", current: true, isDefault: true, worktreePath: null }],
        isRepo: true,
        hasPrimaryRemote: false,
        nextCursor: null,
        totalCount: 1,
      }),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.subscribeVcsStatus, () =>
      Stream.concat(
        Stream.succeed({
          _tag: "snapshot",
          local: {
            isRepo: true,
            hasPrimaryRemote: false,
            isDefaultRef: true,
            refName: "dev",
            hasWorkingTreeChanges: false,
            workingTree: { files: [], insertions: 0, deletions: 0 },
          },
          remote: null,
        }),
        Stream.never,
      ),
    ),
  );
  stack.use(answerRpc(WS_METHODS.workspaceLayoutCommands, () => Effect.succeed({ commands: [] })));
  stack.use(
    answerRpc(WS_METHODS.serverGetHostResources, (_input: never, on: EnvironmentId) =>
      Effect.succeed({
        sampledAt: 0,
        cpuUtilization: on === LAPTOP ? 0.12 : 0.83,
        cpuCount: 8,
        availableMemoryBytes: 8_000_000_000,
        totalMemoryBytes: 16_000_000_000,
        diskFreeBytes: 200_000_000_000,
        diskTotalBytes: 1_000_000_000_000,
      }),
    ),
  );
  const launches: Launch[] = [];
  stack.use(
    answerRpc(
      ORCHESTRATION_V2_WS_METHODS.launchThread,
      (input: OrchestrationV2ThreadLaunchInput, on: EnvironmentId) => {
        launches.push({ on, input });
        return Effect.succeed({ threadId: input.threadId, sequence: 2 });
      },
    ),
  );
  await page.viewport(1600, 900);
  const screen = stack.use(await openApp(`/${ENVIRONMENT_ID}/harbor`));
  stack.defer(startMainAppLocationTracking(screen.router));
  stack.defer(
    subscribeDraftThreadPromotion({
      registry: appAtomRegistry,
      threadRefsAtom: environmentThreadShells.threadRefsAtom,
      threadShellAtom: environmentThreadShells.quietThreadShellAtom,
    }),
  );
  if (options.laptop) {
    stack.defer(async () => {
      await runAtomCommand(appAtomRegistry, environmentCatalog.remove, LAPTOP);
    });
    await runAtomCommand(
      appAtomRegistry,
      environmentCatalog.register,
      new BearerConnectionRegistration({
        target: new BearerConnectionTarget({
          environmentId: LAPTOP,
          label: "Laptop",
          connectionId: "bearer:laptop",
        }),
        profile: new BearerConnectionProfile({
          connectionId: "bearer:laptop",
          environmentId: LAPTOP,
          label: "Laptop",
          httpBaseUrl: "http://laptop.test",
          wsBaseUrl: "ws://laptop.test",
        }),
        credential: new BearerConnectionCredential({ token: "token" }),
      }),
    );
  }
  await until(() => expect(panes()).toHaveLength(1));
  await screen.getByRole("button", { name: "Use the whole window for chats" }).click();
  await pressNewChat(1);
  return { screen, launches, app: stack.move() };
}

/** Waits as long as a busy computer may need. */
const until = <T,>(check: () => T) => vi.waitFor(check, { timeout: 10_000 });

const panes = () =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-galaxy-pane]")).toSorted(
    (a, b) => Number(a.style.order) - Number(b.style.order),
  );
const drafts = () => panes().filter((pane) => pane.querySelector("[data-new-chat]") !== null);
const row = (pane: Element, name: string) =>
  pane.querySelector<HTMLElement>(`[data-new-chat-row="${name}"]`)!;
const chip = (pane: Element, rowName: string, text: string) =>
  Array.from(row(pane, rowName).querySelectorAll<HTMLElement>("button")).find((button) =>
    button.textContent.includes(text),
  )!;
const pressed = (pane: Element, rowName: string) =>
  Array.from(row(pane, rowName).querySelectorAll('button[aria-pressed="true"]')).map(
    (button) => button.textContent,
  );
const laptop = (pane: Element) =>
  pane.querySelector<HTMLElement>(`[data-new-chat-computer="${LAPTOP}"]`);
const messageBox = (pane: Element) =>
  pane.querySelector<HTMLElement>("[data-chat-composer-form] [contenteditable]")!;

async function pressNewChat(expected: number) {
  document.querySelector<HTMLElement>("[data-galaxy-header-new-chat]")!.click();
  await until(() => {
    expect(drafts()).toHaveLength(expected);
    for (const draft of drafts()) {
      expect(messageBox(draft)).toBeTruthy();
      expect(row(draft, "model")).not.toBeNull();
      expect(row(draft, "code").textContent).toContain("dev");
    }
  });
}

async function write(pane: Element, text: string) {
  await userEvent.click(messageBox(pane));
  await userEvent.keyboard(text);
  await until(() => expect(messageBox(pane).textContent).toContain(text));
}

it("shows every choice already made, and keeps the text of several unsent chats", async () => {
  const { app } = await openNewChat();
  await using _app = app;
  const [first] = drafts();
  expect(pressed(first!, "project")).toEqual(["render"]);
  expect(row(first!, "computer").textContent).toContain("83% busy");
  expect(pressed(first!, "code")).toEqual(["Shared folder"]);
  expect(row(first!, "model").textContent).toContain("GPT-5.4");
  expect(row(first!, "permissions").textContent).toContain("Full access");
  expect(row(first!, "permissions").textContent).toContain(
    "Allow commands and edits without prompts.",
  );

  await write(first!, "Paint the boat");
  await pressNewChat(2);
  const second = drafts().find((pane) => pane !== first)!;
  await write(second, "Mend the net");
  expect(messageBox(first!).textContent).toBe("Paint the boat");
  // The chat that was open is still there.
  expect(panes()).toHaveLength(3);
  expect(document.querySelector("[data-galaxy-waiting-chats]")).toBeNull();
});

it("starts on another computer, in its own copy of the code", async () => {
  const { app, launches } = await openNewChat({ laptop: true });
  await using _app = app;
  const [draft] = drafts();
  await until(() => expect(laptop(draft!)?.textContent).toContain("50% busy"));
  await userEvent.click(laptop(draft!)!);
  await until(() => expect(laptop(draft!)!.getAttribute("aria-pressed")).toBe("true"));
  await userEvent.click(chip(draft!, "code", "Its own copy"));
  await until(() => expect(pressed(draft!, "code")).toEqual(["Its own copy"]));
  await write(draft!, "Check the tide");
  await userEvent.keyboard("{Enter}");
  await until(() => expect(launches).toHaveLength(1));
  expect(launches[0]!.on).toBe(LAPTOP);
  expect(launches[0]!.input.workspaceStrategy.type).toBe("worktree");
  expect(launches[0]!.input.initialMessage?.text).toBe("Check the tide");
});

it("starts a chat that asks first, and shows it asking", async () => {
  const { app, launches } = await openNewChat();
  await using _app = app;
  const [draft] = drafts();
  await userEvent.click(row(draft!, "permissions").querySelector("button")!);
  await userEvent.click(page.getByRole("menuitemradio", { name: /Supervised/ }));
  await until(() =>
    expect(row(draft!, "permissions").textContent).toContain(
      "Ask before commands and file changes.",
    ),
  );
  await write(draft!, "Tidy the shed");
  await userEvent.keyboard("{Enter}");
  await until(() => expect(launches).toHaveLength(1));
  expect(launches[0]!.input.runtimeMode).toBe("approval-required");

  announceThread(asking(launches[0]!.input.threadId!));
  await until(() => expect(draft!.textContent).toContain("rm -r shed/old"));
  await expect.element(page.getByRole("button", { name: /^Approve|^Allow/ }).first()).toBeVisible();
});

it("sends one message to two models and opens both chats side by side", async () => {
  const { app, launches } = await openNewChat();
  await using _app = app;
  const [draft] = drafts();
  await userEvent.click(page.getByRole("button", { name: "Add another model" }));
  await userEvent.keyboard("opus");
  await userEvent.click(page.getByRole("option", { name: /Claude Opus 4\.6/ }));
  await until(() =>
    expect(row(draft!, "model").querySelectorAll("[data-new-chat-model]")).toHaveLength(2),
  );
  expect(draft!.textContent).toContain("Each model gets its own chat, side by side");
  expect(pressed(draft!, "code")).toEqual(["Its own copy"]);
  await write(draft!, "Name the boat");
  await userEvent.keyboard("{Enter}");
  await until(() => expect(launches).toHaveLength(2));
  expect(launches.map(({ input }) => input.modelSelection.model).toSorted()).toEqual([
    "claude-opus-4-6",
    "gpt-5.4",
  ]);
  expect(launches.map(({ input }) => input.initialMessage?.text)).toEqual([
    "Name the boat",
    "Name the boat",
  ]);
  for (const { input } of launches) announceThread(threadWithHistory(input.threadId!, 1));
  await until(() => {
    expect(drafts()).toHaveLength(0);
    for (const { input } of launches)
      expect(panes().some((pane) => pane.textContent.includes(`Thread ${input.threadId}`))).toBe(
        true,
      );
  });
  expect(panes()).toHaveLength(3);
});

it("adds a folder as a project and starts the chat in it", async () => {
  const { app, launches } = await openNewChat();
  await using _app = app;
  const [draft] = drafts();
  using _browse = answerRpc(WS_METHODS.filesystemBrowse, () =>
    Effect.succeed({ parentPath: "/workspace/", entries: [] }),
  );
  const added: ProjectMutation[] = [];
  using _create = answerRpc(WS_METHODS.projectsMutate, (mutation: ProjectMutation) =>
    Effect.sync(() => {
      added.push(mutation);
      announceProject({ id: mutation.projectId, title: "ropes" });
      return { id: mutation.projectId, title: "ropes", workspaceRoot: "/workspace/ropes" };
    }),
  );
  await write(draft!, "Sort the ropes");
  await userEvent.click(chip(draft!, "project", "Add"));
  await userEvent.click(page.getByText("Local folder", { exact: true }));
  const path = page.getByRole("dialog").getByRole("combobox");
  await path.fill("/workspace/ropes");
  await userEvent.keyboard("{Enter}");
  await until(() => expect(added).toHaveLength(1));
  expect(added[0]).toMatchObject({ type: "project.create", workspaceRoot: "/workspace/ropes" });
  await until(() => expect(pressed(draft!, "project")).toEqual(["ropes"]));
  expect(messageBox(draft!).textContent).toBe("Sort the ropes");
  await userEvent.click(messageBox(draft!));
  await userEvent.keyboard("{Enter}");
  await until(() => expect(launches).toHaveLength(1));
  expect(launches[0]!.input.projectId).toBe(added[0]!.projectId);
});

it("puts a ticket from the board in the first message", async () => {
  const { app, launches } = await openNewChat();
  await using _app = app;
  using _board = answerBoard();
  const [draft] = drafts();
  await userEvent.click(chip(draft!, "start", "Ticket"));
  await userEvent.click(page.getByRole("option", { name: /Paint the pier/ }));
  await until(() => expect(messageBox(draft!).textContent).toContain("AB-12: Paint the pier"));
  await userEvent.click(messageBox(draft!));
  await userEvent.keyboard("{Enter}");
  await until(() => expect(launches).toHaveLength(1));
  expect(launches[0]!.input.initialMessage?.text).toBe(
    "AB-12: Paint the pier\n\nTwo coats.\n\nDone when:\nIt is blue.",
  );
});

it("puts an issue in the first message", async () => {
  const issue = {
    tracker: "github",
    host: "github.com",
    scope: "practice/render",
    key: "7",
    displayKey: "#7",
    url: "https://github.com/practice/render/issues/7",
    title: "The gate squeaks",
    projectId: "project-render",
    projectTitle: "render",
  };
  const { app } = await openNewChat();
  await using _app = app;
  using _list = answerRpc(WS_METHODS.issuesList, () =>
    Effect.succeed({ viewers: {}, trackers: [], entries: [issue], errors: [], nextCursors: [] }),
  );
  using _detail = answerRpc(WS_METHODS.issuesDetail, () =>
    Effect.succeed({ ...issue, body: "Only when it rains." }),
  );
  const [draft] = drafts();
  await userEvent.click(chip(draft!, "start", "Issue"));
  await userEvent.click(page.getByRole("option", { name: /The gate squeaks/ }));
  await until(() => expect(messageBox(draft!).textContent).toContain("#7: The gate squeaks"));
  expect(messageBox(draft!).textContent).toContain(issue.url);
  expect(messageBox(draft!).textContent).toContain("Only when it rains.");
});

it("puts a pull request in the first message, in its own copy of the code", async () => {
  const pullRequest = {
    number: 42,
    title: "Oil the gate",
    url: "https://github.com/practice/render/pull/42",
    baseBranch: "dev",
    headBranch: "oil-the-gate",
    state: "open",
  };
  const { app, launches } = await openNewChat();
  await using _app = app;
  using _resolve = answerRpc(WS_METHODS.gitResolvePullRequest, () =>
    Effect.succeed({ pullRequest }),
  );
  using _prepare = answerRpc(WS_METHODS.gitPreparePullRequestThread, () =>
    Effect.succeed({
      pullRequest,
      branch: "oil-the-gate",
      worktreePath: "/workspace/copies/oil-the-gate",
      isOnPullRequestHead: true,
    }),
  );
  const [draft] = drafts();
  await userEvent.click(chip(draft!, "start", "Pull request"));
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("#42");
  await expect.element(dialog.getByText("Oil the gate")).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await until(() => expect(messageBox(draft!).textContent).toContain(pullRequest.url));
  await userEvent.click(messageBox(draft!));
  await userEvent.keyboard("{Enter}");
  await until(() => expect(launches).toHaveLength(1));
  expect(launches[0]!.input.initialMessage?.text).toContain(pullRequest.url);
  expect(JSON.stringify(launches[0]!.input)).toContain("/workspace/copies/oil-the-gate");
});

it("turns an unsent chat into a problem report and keeps its text", async () => {
  const { app } = await openNewChat();
  await using _app = app;
  const scratch = ProjectId.make("project-scratch");
  using _prepare = answerRpc(WS_METHODS.serverPrepareTriage, () =>
    Effect.succeed({ prompt: "[triage-playbook.md](/workspace/triage/triage-playbook.md)" }),
  );
  using _scratch = answerRpc(WS_METHODS.projectsEnsureScratch, () =>
    Effect.sync(() => {
      announceProject({ id: scratch, title: "scratch" });
      return { projectId: scratch };
    }),
  );
  const [draft] = drafts();
  await write(draft!, "The gate squeaks");
  await userEvent.click(chip(draft!, "start", "Report a problem"));
  await until(() => expect(messageBox(draft!).textContent).toContain("triage-playbook.md"));
  expect(messageBox(draft!).textContent).toContain("The gate squeaks");
  await until(() => expect(pressed(draft!, "project")).toEqual(["No project"]));
  expect(drafts()).toHaveLength(1);
});

it.each([
  ["six panes on a 1920x1080 screen", 1920, 1080, 6],
  ["a 1280x800 laptop", 1280, 800, 2],
] as const)("fits %s", async (_screen, width, height, count) => {
  const { app } = await openNewChat({ laptop: true });
  await using _app = app;
  await page.viewport(width, height);
  for (let index = 2; index < count; index += 1) await pressNewChat(index);
  await page.getByRole("button", { name: `Show ${count} chats` }).click();
  await until(() => expect(panes()).toHaveLength(count));
  await until(() => expect(laptop(drafts()[0]!)).not.toBeNull());
  for (const draft of drafts()) {
    const box = draft.getBoundingClientRect();
    expect(messageBox(draft).getBoundingClientRect().bottom).toBeLessThanOrEqual(box.bottom);
    for (const button of draft.querySelectorAll("[data-new-chat-row] button")) {
      const edge = button.getBoundingClientRect();
      expect(edge.left).toBeGreaterThanOrEqual(box.left);
      expect(edge.right).toBeLessThanOrEqual(box.right + 1);
    }
    // Everything that must be seen before sending is on screen without scrolling.
    const rows = draft.querySelector("[data-new-chat]")!.getBoundingClientRect();
    expect(row(draft, "permissions").getBoundingClientRect().bottom).toBeLessThanOrEqual(
      rows.bottom + 1,
    );
  }
});

function answerBoard(): Disposable {
  const real = globalThis.fetch;
  const replies: Record<string, unknown> = {
    "api/todo-all": { ok: true, tickets: [{ id: "AB-12", name: "Paint the pier", st: "open" }] },
    "api/todo-show?id=AB-12": {
      ok: true,
      kind: "ticket",
      ticket: {
        id: "AB-12",
        title: "Paint the pier",
        body: "Two coats.",
        done_when: "It is blue.",
      },
    },
  };
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith(BOARD)) return real(input, init);
    const response = new Response(JSON.stringify(replies[url.slice(BOARD.length)] ?? {}));
    Object.defineProperty(response, "url", { value: url });
    return response;
  };
  return {
    [Symbol.dispose]: () => {
      globalThis.fetch = real;
    },
  };
}

function asking(threadId: string): FakeThread {
  const history = threadWithHistory(threadId, 1);
  const requestId = RuntimeRequestId.make("practice-approval");
  const { type: _type, ...base } = history.items[1]!;
  return {
    ...history,
    runs: [{ ...history.runs[0]!, status: "running", completedAt: null }],
    items: [
      history.items[0]!,
      {
        ...base,
        id: TurnItemId.make("practice-approval-item"),
        status: "waiting",
        completedAt: null,
        type: "approval_request",
        requestId,
        requestKind: "command",
        prompt: "rm -r shed/old",
      } as unknown as OrchestrationV2TurnItem,
    ],
    runtimeRequests: [
      {
        id: requestId,
        kind: "command",
        nodeId: null,
        providerTurnId: null,
        nativeRequestRef: null,
        status: "pending",
        responseCapability: { type: "live" },
        createdAt: history.runs[0]!.requestedAt,
        resolvedAt: null,
      } as unknown as OrchestrationV2RuntimeRequest,
    ],
  };
}
