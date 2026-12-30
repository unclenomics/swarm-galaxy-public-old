import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import { partitionThreadList } from "@t3tools/client-runtime/state/thread-list";
import { MessageId, RunId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
  type OrchestrationV2SearchThreadsInput,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  compileResolvedKeybindingsConfig,
  DEFAULT_RESOLVED_KEYBINDINGS,
} from "@t3tools/shared/keybindings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { useState } from "react";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import {
  answerRpc,
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  PROJECT_ID,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { undoLatestThreadAction } from "../../hooks/showThreadUndoNotice";
import { refreshArchivedThreadsForEnvironment } from "../../lib/archivedThreadsState";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import type { ThreadRouteTarget } from "../../threadRoutes";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { useUiStateStore } from "../../uiStateStore";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { SidebarProvider } from "../ui/sidebar";
import { type GalaxyOpenPlace, GalaxyThreadList } from "./GalaxyThreadList";
import "./galaxyTheme.css";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the socket is the only fake layer, and everything above it is the app's own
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

const NOW = Date.parse("2026-03-17T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const ago = (hours: number) => DateTime.makeUnsafe(NOW - hours * HOUR);
const keyOf = (id: string) => `${ENVIRONMENT_ID}:${id}`;

type ShellChange = Partial<OrchestrationV2ThreadShell>;

/** A chat whose last answer was read an hour ago, changed by `change`. */
function chat(id: string, title: string, change: ShellChange = {}): OrchestrationV2ThreadShell {
  const threadId = ThreadId.make(id);
  const instanceId = ProviderInstanceId.make("codex");
  return {
    id: threadId,
    projectId: PROJECT_ID,
    title,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: "main",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    latestRunId: RunId.make(`${id}-run`),
    latestRunRequestedAt: ago(3),
    latestRunStartedAt: ago(3),
    latestRunCompletedAt: ago(2),
    activeRunId: null,
    status: "completed",
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    latestVisibleMessage: null,
    latestUserMessageAt: ago(3),
    hasActionableProposedPlan: false,
    itemCount: 2,
    visibleItemCount: 2,
    createdAt: ago(4),
    updatedAt: ago(2),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: ago(1),
    deletedAt: null,
    ...change,
  };
}

const working = (id: string): ShellChange => ({
  status: "running",
  activeRunId: RunId.make(`${id}-run`),
  latestRunCompletedAt: null,
  activityRunStartedAt: ago(3),
  activityRunStatus: "running",
});
const asking = (id: string, kind: "user_input" | "command"): ShellChange => ({
  ...working(id),
  status: "waiting",
  activityRunStatus: "waiting",
  pendingRuntimeRequest: {
    id: RuntimeRequestId.make(`${id}-request`),
    kind,
    createdAt: ago(1),
    blocking: true,
  },
});

/** What the server does with the commands the list sends. */
function applyCommand(
  shell: OrchestrationV2ThreadShell,
  command: OrchestrationV2Command,
): OrchestrationV2ThreadShell {
  const now = ago(0);
  const awake = { snoozedUntil: null, snoozedAt: null };
  switch (command.type) {
    case "thread.pin":
      return {
        ...shell,
        ...awake,
        pinnedAt: now,
        pinOrderKey: command.orderKey ?? null,
        settledOverride: shell.settledOverride === "settled" ? "active" : shell.settledOverride,
        settledAt: null,
      };
    case "thread.unpin":
      return { ...shell, pinnedAt: null, pinOrderKey: null };
    case "thread.settle":
      return {
        ...shell,
        ...awake,
        settledOverride: "settled",
        settledAt: now,
        pinnedAt: null,
        pinOrderKey: null,
      };
    case "thread.unsettle":
      return { ...shell, settledOverride: "active", settledAt: null, unsettledAt: now };
    case "thread.snooze":
      return {
        ...shell,
        snoozedUntil: DateTime.makeUnsafe(command.snoozedUntil),
        snoozedAt: now,
      };
    case "thread.unsnooze":
      return { ...shell, ...awake };
    case "thread.active.reorder":
      return { ...shell, activeOrderKey: command.orderKey, activeOrderAt: now };
    case "thread.pin.reorder":
      return { ...shell, pinOrderKey: command.orderKey };
    case "thread.metadata.update":
      return { ...shell, title: command.title ?? shell.title };
    case "thread.mark-unread":
      return { ...shell, lastVisitedAt: null };
    case "thread.archive":
      return { ...shell, archivedAt: now };
    case "thread.unarchive":
      return { ...shell, archivedAt: null };
    default:
      return shell;
  }
}

interface SearchHit {
  readonly id: string;
  readonly text: string;
}

// The app keeps one connection for the whole file, so each test's server goes on with it.
const connection: {
  shells: Queue.Queue<OrchestrationV2ShellStreamItem> | null;
  sequence: number;
} = { shells: null, sequence: 10 };

/** A server that keeps these chats and changes them as it is told. */
function startServer(chats: ReadonlyArray<OrchestrationV2ThreadShell>, said: SearchHit[] = []) {
  const stack = new DisposableStack();
  localStorage.clear();
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  useThreadSelectionStore.getState().clearSelection();
  useUiStateStore.setState(useUiStateStore.getInitialState(), true);
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, confirmThreadUnpin: false });
  // Only the date stands still. Timers run, for the Undo that goes away by itself.
  vi.setSystemTime(NOW);
  stack.defer(() => void vi.useRealTimers());
  const shells = new Map(chats.map((shell) => [shell.id as string, shell]));
  const commands: OrchestrationV2Command[] = [];
  const project = {
    id: PROJECT_ID,
    title: "render",
    workspaceRoot: "/workspace/render",
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const snapshot = () => ({
    schemaVersion: 1 as const,
    snapshotSequence: connection.sequence,
    projects: [project],
    threads: [...shells.values()].filter((shell) => shell.archivedAt === null),
    archivedThreads: [],
  });
  const send = (item: OrchestrationV2ShellStreamItem) => {
    if (connection.shells !== null) Queue.offerUnsafe(connection.shells, item);
  };
  const change = (id: string, patch: ShellChange) => {
    const before = shells.get(id)!;
    const after = { ...before, ...patch };
    shells.set(id, after);
    const wasArchived = before.archivedAt !== null;
    if (wasArchived !== (after.archivedAt !== null)) {
      connection.sequence += 1;
      send({
        kind: "thread.removed",
        sequence: connection.sequence,
        location: wasArchived ? "archive" : "active",
        threadId: after.id,
      });
    }
    connection.sequence += 1;
    send({
      kind: "thread.updated",
      sequence: connection.sequence,
      location: after.archivedAt === null ? "active" : "archive",
      thread: after,
    });
  };
  // Ours first: installing the environment sends its first snapshot.
  stack.use(
    answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeShell, () =>
      Stream.unwrap(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<OrchestrationV2ShellStreamItem>();
          yield* Queue.offerAll(queue, [
            { kind: "snapshot", snapshot: snapshot() },
            { kind: "synchronized" },
          ]);
          connection.shells = queue;
          return Stream.fromQueue(queue);
        }),
      ),
    ),
  );
  stack.use(
    answerRpc(
      ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
      (command: OrchestrationV2Command & { readonly threadId?: ThreadId }) =>
        Effect.sync(() => {
          commands.push(command);
          const shell = command.threadId && shells.get(command.threadId);
          if (shell) change(shell.id, applyCommand(shell, command));
          return { sequence: connection.sequence };
        }),
    ),
  );
  stack.use(
    answerRpc(ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot, () =>
      Effect.sync(() => ({
        ...snapshot(),
        threads: [...shells.values()].filter((shell) => shell.archivedAt !== null),
      })),
    ),
  );
  stack.use(
    answerRpc(
      ORCHESTRATION_V2_WS_METHODS.searchThreads,
      ({ query, archived }: OrchestrationV2SearchThreadsInput) =>
        Effect.succeed({
          matches: said
            .filter((hit) => hit.text.includes(query))
            .filter((hit) => (shells.get(hit.id)?.archivedAt != null) === (archived === true))
            .map((hit) => ({
              threadId: ThreadId.make(hit.id),
              messageId: MessageId.make(`${hit.id}-said`),
              role: "assistant" as const,
              snippet: hit.text,
              createdAt: DateTime.formatIso(ago(3)),
              updatedAt: DateTime.formatIso(ago(3)),
            })),
        }),
    ),
  );
  stack.use(
    installFakeEnvironment([], {
      providers: [CODEX_PROVIDER, CLAUDE_PROVIDER],
      // A browser keeps mod and a number for its tabs, so only the desktop app has it by default.
      keybindings: [
        ...DEFAULT_RESOLVED_KEYBINDINGS,
        ...compileResolvedKeybindingsConfig([{ key: "mod+3", command: "thread.jump.3" }]),
      ],
    }),
  );
  connection.sequence += 1;
  send({ kind: "snapshot", snapshot: snapshot() });
  send({ kind: "synchronized" });
  refreshArchivedThreadsForEnvironment(ENVIRONMENT_ID);
  return {
    commands,
    change,
    shell: (id: string) => shells.get(id)!,
    sent: (type: OrchestrationV2Command["type"]) =>
      commands.flatMap((command) =>
        command.type === type && "threadId" in command ? [command.threadId as string] : [],
      ),
    [Symbol.dispose]: () => stack.dispose(),
  };
}

type Opened = { readonly chat: ThreadRouteTarget; readonly place: GalaxyOpenPlace };

function ListAlone({
  opened,
  open = [],
  foldedAtFirst = false,
  ticketNames,
}: {
  readonly opened: Opened[];
  readonly open?: ReadonlyArray<string>;
  readonly foldedAtFirst?: boolean;
  readonly ticketNames?: ReadonlyMap<string, string>;
}) {
  const [active, setActive] = useState<string | null>(open[0] ?? null);
  const [folded, setFolded] = useState(foldedAtFirst);
  return (
    <AppAtomRegistryProvider>
      <SharedTooltipProvider>
        <SidebarProvider>
          <div
            data-list-frame=""
            // oxlint-disable-next-line shadcn/no-unknown-classes -- GE workspace classes are defined in ./galaxyTheme.css
            className="ge-theme-root ge-chat-workspace dark flex h-dvh w-72 flex-col"
          >
            <GalaxyThreadList
              visible
              activeThreadKey={active}
              openThreadKeys={open}
              folded={folded}
              onFoldedChange={setFolded}
              ticketNames={ticketNames}
              onOpen={(chat, place) => {
                opened.push({ chat, place });
                if (chat.kind === "server" && place === "here")
                  setActive(keyOf(chat.threadRef.threadId));
              }}
              onNewChat={() => {}}
              onClose={() => {}}
            />
          </div>
        </SidebarProvider>
      </SharedTooltipProvider>
    </AppAtomRegistryProvider>
  );
}

/** Waits as long as a busy computer may need. */
const until = <T,>(check: () => T) => vi.waitFor(check, { timeout: 5_000 });
const rowOf = (id: string) =>
  document.querySelector<HTMLElement>(`[data-galaxy-chat="${keyOf(id)}"]`)!;
const sectionOf = (id: string) => rowOf(id)?.dataset.chatSection;
const idsIn = (section: string) =>
  Array.from(document.querySelectorAll<HTMLElement>(`[data-chat-section="${section}"]`), (row) =>
    row.dataset.galaxyChat!.slice(`${ENVIRONMENT_ID}:`.length),
  );
const openSection = async (section: string) => {
  const heading = document.querySelector<HTMLElement>(
    `[data-galaxy-chat-section="${section}"] button[aria-expanded="false"]`,
  );
  if (heading) await userEvent.click(heading);
};

it("lists every chat in the section T3's own rules give it", async () => {
  const chats = [
    chat("pinned", "Pinned chat", { pinnedAt: ago(5) }),
    chat("pinned-working", "Pinned and busy", { ...working("pinned-working"), pinnedAt: ago(6) }),
    chat("read", "Read chat"),
    chat("unread", "Unread chat", { lastVisitedAt: ago(9) }),
    chat("failed", "Broken chat", { status: "failed", lastVisitedAt: ago(9) }),
    chat("question", "Question chat", asking("question", "user_input")),
    chat("approval", "Approval chat", asking("approval", "command")),
    chat("busy", "Busy chat", working("busy")),
    chat("later", "Later chat", { snoozedAt: ago(1), snoozedUntil: ago(-5) }),
    chat("settled", "Settled chat", { settledOverride: "settled", settledAt: ago(2) }),
    chat("archived", "Archived chat", { archivedAt: ago(20) }),
  ];
  using _server = startServer(chats);
  await page.viewport(1280, 800);
  await using _screen = await render(<ListAlone opened={[]} />);
  await until(() => expect(rowOf("read")).toBeTruthy());
  await until(() =>
    expect(document.querySelector('[data-galaxy-chat-section="archived"]')).not.toBeNull(),
  );
  await openSection("settled");
  await openSection("archived");
  await until(() => expect(sectionOf("archived")).toBe("archived"));

  const own = partitionThreadList({
    threads: chats
      .filter((shell) => shell.archivedAt === null)
      .map((shell) => presentThreadShell(ENVIRONMENT_ID, shell)),
    now: DateTime.formatIso(ago(0)),
    scopedProjectKeys: null,
    workingShelfEnabled: true,
  });
  const ids = (threads: ReadonlyArray<{ readonly id: string }>) => threads.map(({ id }) => id);
  expect(idsIn("pinned")).toEqual(ids(own.pinnedThreads));
  expect(idsIn("active").toSorted()).toEqual(ids(own.activeThreads).toSorted());
  expect(idsIn("working")).toEqual(ids(own.workingThreads));
  expect(idsIn("snoozed")).toEqual(ids(own.snoozedThreads));
  expect(idsIn("settled")).toEqual(ids(own.settledThreads));
  expect(idsIn("archived")).toEqual(["archived"]);
  // The two that ask come first, and each says so in words.
  expect(idsIn("active").slice(0, 2).toSorted()).toEqual(["approval", "question"]);
  expect(rowOf("question").textContent).toContain("Input");
  expect(rowOf("approval").textContent).toContain("Approval");
  expect(rowOf("failed").textContent).toContain("Failed");
  expect(rowOf("unread").textContent).toContain("Done");
  expect(rowOf("read").textContent).not.toContain("Done");
});

const menuItem = (name: string) => page.getByRole("menuitem", { name, exact: true });
const openMenu = (id: string) => userEvent.click(rowOf(id), { button: "right" });
const undo = () => document.querySelector<HTMLElement>(".galaxy-chat-list-foot ul button");

it("pins, renames, snoozes and archives a chat from its row", async () => {
  using server = startServer([
    chat("harbor", "Harbor map"),
    chat("forest", "Forest map", { pinnedAt: ago(5) }),
    chat("tower", "Tower map"),
  ]);
  await page.viewport(1280, 800);
  await using _screen = await render(<ListAlone opened={[]} />);
  await until(() => expect(sectionOf("harbor")).toBe("active"));

  // The three actions used most are on the row under the pointer.
  await userEvent.hover(rowOf("harbor"));
  await page.elementLocator(rowOf("harbor")).getByRole("button", { name: "Pin" }).click();
  await until(() => expect(idsIn("pinned")).toEqual(["harbor", "forest"]));
  expect(server.sent("thread.pin")).toEqual(["harbor"]);

  await userEvent.dblClick(rowOf("harbor"));
  const field = page.getByRole("textbox", { name: "Thread title" });
  await expect.element(field).toHaveFocus();
  await field.fill("Harbor lights");
  await userEvent.keyboard("{Enter}");
  await until(() => expect(rowOf("harbor").textContent).toContain("Harbor lights"));
  expect(server.shell("harbor").title).toBe("Harbor lights");

  rowOf("harbor").querySelector<HTMLElement>("[data-sidebar-row]")!.focus();
  await userEvent.keyboard("{F2}");
  await expect.element(field).toHaveFocus();
  await field.fill("Not this one");
  await userEvent.keyboard("{Escape}");
  await until(() => expect(rowOf("harbor").textContent).toContain("Harbor lights"));

  await openMenu("tower");
  await expect.element(menuItem("Archive")).toBeVisible();
  expect(page.getByRole("menuitem", { name: /delete/i }).elements()).toHaveLength(0);
  await menuItem("Snooze").click();
  await page.getByRole("menuitem", { name: /In 3 hours/ }).click();
  await until(() => expect(sectionOf("tower")).toBe("snoozed"));
  await userEvent.hover(rowOf("tower"));
  await page.elementLocator(rowOf("tower")).getByRole("button", { name: "Wake" }).click();
  await until(() => expect(sectionOf("tower")).toBe("active"));

  await openMenu("tower");
  await menuItem("Archive").click();
  await until(() => expect(rowOf("tower")).toBeNull());
  await until(() =>
    expect(document.querySelector('[data-galaxy-chat-section="archived"]')).not.toBeNull(),
  );
  await openSection("archived");
  await userEvent.click(rowOf("tower"));
  await until(() => expect(sectionOf("tower")).toBe("active"));
  expect(server.sent("thread.unarchive")).toEqual(["tower"]);
});

it("settles several chats at once and brings them back with one undo", async () => {
  const names = ["one", "two", "three", "four", "five", "six"];
  using server = startServer([
    ...names.map((name) => chat(name, `Chat ${name}`)),
    chat("unread", "Unread chat", { lastVisitedAt: ago(9) }),
    chat("question", "Question chat", asking("question", "user_input")),
  ]);
  const opened: Opened[] = [];
  await page.viewport(1280, 800);
  await using _screen = await render(<ListAlone opened={opened} />);
  await until(() => expect(idsIn("active")).toHaveLength(8));
  const rows = idsIn("active").filter((id) => names.includes(id));
  const before = idsIn("active");

  await userEvent.click(rowOf(rows[0]!), { modifiers: ["Control"] });
  await userEvent.click(rowOf(rows[4]!), { modifiers: ["Shift"] });
  const picked = document.querySelector<HTMLElement>("[data-galaxy-chats-picked]")!;
  // The unread chat may lie between the two, and then it is picked as well.
  const range = before.slice(before.indexOf(rows[0]!), before.indexOf(rows[4]!) + 1);
  expect(picked.textContent).toContain(`${range.length} chats picked`);
  expect(opened).toEqual([]);
  await page.elementLocator(picked).getByRole("button", { name: "Settle" }).click();
  await until(() => expect(idsIn("active")).toEqual(before.filter((id) => !range.includes(id))));
  await openSection("settled");
  await until(() => expect(idsIn("settled").toSorted()).toEqual(range.toSorted()));
  await until(() =>
    expect(undo()?.closest("ul")?.textContent).toContain(`Settled ${range.length}`),
  );
  await userEvent.click(undo()!);
  await until(() => expect(idsIn("active").toSorted()).toEqual(before.toSorted()));

  // "Settle finished" leaves what was not read and what waits for you.
  await userEvent.click(document.querySelector("[data-galaxy-settle-finished]")!);
  await until(() => expect(idsIn("active").toSorted()).toEqual(["question", "unread"]));
  expect(document.querySelector("[data-galaxy-settle-finished]")).toBeNull();
  expect(undoLatestThreadAction()).toBe(true);
  await until(() => expect(idsIn("active").toSorted()).toEqual(before.toSorted()));
  // The list changes ahead of the server, which hears about every chat a moment later.
  await until(() =>
    expect(server.sent("thread.unsettle")).toHaveLength(range.length + names.length),
  );
  for (const id of before) expect(server.shell(id).settledOverride).not.toBe("settled");
});

it("moves a chat that starts to wait for you to the top of Active", async () => {
  using server = startServer([
    chat("harbor", "Harbor map"),
    chat("forest", "Forest map"),
    chat("tower", "Tower map", working("tower")),
  ]);
  await page.viewport(1280, 800);
  await using _screen = await render(<ListAlone opened={[]} />);
  await until(() => expect(sectionOf("tower")).toBe("working"));
  server.change("tower", asking("tower", "command"));
  await until(() => expect(idsIn("active")[0]).toBe("tower"));
  expect(rowOf("tower").textContent).toContain("Approval");
  expect(document.querySelector('[data-galaxy-chat-section="working"]')).toBeNull();
});

it("copies a chat's link from its menu and with the keys", async () => {
  using _server = startServer([chat("harbor", "Harbor map"), chat("forest", "Forest map")]);
  const copied: string[] = [];
  using _write = vi.spyOn(navigator.clipboard, "write").mockImplementation(async ([item]) => {
    copied.push(await (await item!.getType("text/plain")).text());
  });
  await page.viewport(1280, 800);
  await using _screen = await render(<ListAlone opened={[]} />);
  await until(() => expect(rowOf("harbor")).toBeTruthy());
  await openMenu("harbor");
  await menuItem("Copy link").click();
  await until(() => expect(copied).toHaveLength(1));
  expect(copied[0]).toContain(`${ENVIRONMENT_ID}/harbor`);
  rowOf("forest").querySelector<HTMLElement>("[data-sidebar-row]")!.focus();
  await userEvent.keyboard("{Control>}{Shift>}c{/Shift}{/Control}");
  await until(() => expect(copied).toHaveLength(2));
  expect(copied[1]).toContain(`${ENVIRONMENT_ID}/forest`);
});

it("settles the chats that were hidden before, once, with one undo", async () => {
  using server = startServer([
    chat("harbor", "Harbor map"),
    chat("forest", "Forest map"),
    chat("tower", "Tower map"),
  ]);
  localStorage.setItem(
    "galaxy.chat.hidden",
    JSON.stringify([keyOf("harbor"), keyOf("forest"), keyOf("gone")]),
  );
  await page.viewport(1280, 800);
  {
    await using _screen = await render(<ListAlone opened={[]} />);
    await until(() => expect(idsIn("active")).toEqual(["tower"]));
    await until(() => expect(localStorage.getItem("galaxy.chat.hidden")).toBeNull());
    expect(server.sent("thread.settle").toSorted()).toEqual(["forest", "harbor"]);
    await until(() => expect(undo()?.closest("ul")?.textContent).toContain("Settled 2"));
    await userEvent.click(undo()!);
    await until(() => expect(idsIn("active").toSorted()).toEqual(["forest", "harbor", "tower"]));
  }
  // Opened again, nothing is hidden or settled a second time.
  await using _again = await render(<ListAlone opened={[]} />);
  await until(() => expect(idsIn("active")).toHaveLength(3));
  expect(server.sent("thread.settle")).toHaveLength(2);
});

it("finds a word said in a settled or archived chat and opens it", async () => {
  using _server = startServer(
    [
      chat("harbor", "Harbor map"),
      chat("old", "Old notes", { settledOverride: "settled", settledAt: ago(400) }),
      chat("older", "Lantern list", { archivedAt: ago(500) }),
      chat("oldest", "Cellar", { archivedAt: ago(400) }),
    ],
    [
      { id: "old", text: "The lantern hangs above the gate" },
      { id: "oldest", text: "A lantern under the stairs" },
    ],
  );
  const opened: Opened[] = [];
  await page.viewport(1280, 800);
  await using _screen = await render(<ListAlone opened={opened} />);
  await until(() => expect(rowOf("harbor")).toBeTruthy());
  await page.getByRole("combobox", { name: "Search chats" }).fill("lantern");
  const results = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>("[data-galaxy-chat-result]"),
      (result) => result.textContent,
    );
  await until(() => expect(results()).toHaveLength(3));
  expect(results()[0]).toContain("Old notes");
  expect(results()[0]).toContain("Settled");
  expect(results()[0]).toContain("lantern hangs");
  expect(results()[1]).toContain("Lantern list");
  expect(results()[1]).toContain("Archived");
  expect(results()[2]).toContain("Archived");
  expect(results()[2]).toContain("lantern under");
  await userEvent.keyboard("{Enter}");
  expect(opened).toEqual([
    {
      chat: { kind: "server", threadRef: { environmentId: ENVIRONMENT_ID, threadId: "old" } },
      place: "here",
    },
  ]);
});

it("opens a chat here or beside, and steps through the list with the keys", async () => {
  using _server = startServer([
    chat("harbor", "Harbor map"),
    chat("forest", "Forest map"),
    chat("tower", "Tower map"),
  ]);
  const opened: Opened[] = [];
  const last = () => {
    const entry = opened.at(-1);
    return entry?.chat.kind === "server" ? [entry.chat.threadRef.threadId, entry.place] : null;
  };
  await page.viewport(1280, 800);
  await using _screen = await render(<ListAlone opened={opened} />);
  await until(() => expect(idsIn("active")).toHaveLength(3));
  const [first, second, third] = idsIn("active") as [string, string, string];
  await userEvent.click(rowOf(first));
  expect(last()).toEqual([first, "here"]);
  await userEvent.click(rowOf(second), { modifiers: ["Shift"] });
  expect(last()).toEqual([second, "beside"]);
  await userEvent.click(rowOf(third), { button: "middle" });
  expect(last()).toEqual([third, "beside"]);
  await userEvent.hover(rowOf(second));
  await page.elementLocator(rowOf(second)).getByRole("button", { name: "Open beside" }).click();
  expect(last()).toEqual([second, "beside"]);
  await openMenu(third);
  await page.getByRole("menuitem", { name: /^Open beside/ }).click();
  await until(() => expect(last()).toEqual([third, "beside"]));
  rowOf(second).querySelector<HTMLElement>("[data-sidebar-row]")!.focus();
  await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
  expect(last()).toEqual([second, "beside"]);

  await userEvent.keyboard("{Control>}{Shift>}]{/Shift}{/Control}");
  expect(last()).toEqual([second, "here"]);
  await userEvent.keyboard("{Control>}{Shift>}[[{/Shift}{/Control}");
  expect(last()).toEqual([first, "here"]);
  await userEvent.keyboard("{Control>}3{/Control}");
  expect(last()).toEqual([third, "here"]);
});

it("drags a chat to pin, reorder and settle it, and out of the list with its address", async () => {
  using server = startServer([
    chat("harbor", "Harbor map", { pinnedAt: ago(5) }),
    chat("forest", "Forest map"),
    chat("tower", "Tower map"),
    chat("bridge", "Bridge map"),
    chat("old", "Old map", { settledOverride: "settled", settledAt: ago(30) }),
  ]);
  await page.viewport(1280, 800);
  await using _screen = await render(<ListAlone opened={[]} />);
  await until(() => expect(idsIn("active")).toHaveLength(3));
  using stack = new DisposableStack();
  const carried: string[] = [];
  const onStart = (event: DragEvent) =>
    carried.push(event.dataTransfer!.getData("application/x-swarm-galaxy-chat"));
  window.addEventListener("dragstart", onStart);
  stack.defer(() => window.removeEventListener("dragstart", onStart));
  const heading = (section: string) =>
    document.querySelector<HTMLElement>(`[data-chat-drop="section:${section}"]`)!;

  const [first, second, third] = idsIn("active") as [string, string, string];
  await userEvent.dragAndDrop(rowOf(third), rowOf(first), { targetPosition: { x: 40, y: 4 } });
  await until(() => expect(idsIn("active")).toEqual([third, first, second]));
  expect(JSON.parse(carried[0]!)).toEqual({ environmentId: ENVIRONMENT_ID, threadId: third });
  expect(server.sent("thread.active.reorder")).toContain(third);

  await userEvent.dragAndDrop(rowOf(second), heading("pinned"), {
    targetPosition: { x: 40, y: 10 },
  });
  await until(() => expect(sectionOf(second)).toBe("pinned"));
  await userEvent.dragAndDrop(rowOf(first), heading("settled"), {
    targetPosition: { x: 40, y: 10 },
  });
  await until(() => expect(server.sent("thread.settle")).toEqual([first]));
  await until(() => expect(idsIn("active")).toEqual([third]));
});

it("filters worker chats and names each by its ticket", async () => {
  const codes = "[aa][1XX][desktop][1H][AB-012]";
  using _server = startServer([
    chat("mine", "Harbor map"),
    chat("worker", codes),
    chat("unnamed", "[aa][1XX][desktop][1H][AB-034]"),
  ]);
  await page.viewport(1280, 800);
  await using _screen = await render(
    <ListAlone opened={[]} ticketNames={new Map([["AB-012", "The flooded cellar"]])} />,
  );
  await until(() => expect(idsIn("active")).toHaveLength(3));
  expect(rowOf("worker").textContent).toContain("The flooded cellar");
  expect(rowOf("worker").textContent).not.toContain("1XX");
  expect(rowOf("unnamed").textContent).toContain("AB-034");
  await page.getByRole("button", { name: "Workers", exact: true }).click();
  expect(idsIn("active").toSorted()).toEqual(["unnamed", "worker"]);
  await page.getByRole("button", { name: "Yours", exact: true }).click();
  expect(idsIn("active")).toEqual(["mine"]);
  await page.getByRole("button", { name: "All", exact: true }).click();
  await page.getByRole("combobox", { name: "Search chats" }).fill("cellar");
  await until(() => expect(document.querySelectorAll("[data-galaxy-chat-result]")).toHaveLength(1));
});

it("folds to icons that say what each chat is and does", async () => {
  using _server = startServer([
    chat("harbor", "Harbor map"),
    chat("forest", "Forest map"),
    chat("question", "Question chat", asking("question", "user_input")),
    chat("busy", "Busy chat", working("busy")),
  ]);
  const opened: Opened[] = [];
  await page.viewport(1280, 800);
  await using _screen = await render(
    <ListAlone opened={opened} open={[keyOf("forest"), keyOf("busy")]} />,
  );
  await until(() => expect(rowOf("harbor")).toBeTruthy());
  await page.getByRole("button", { name: "Fold the list to icons" }).click();
  const rail = page.getByRole("navigation", { name: "Chats" });
  const names = () =>
    rail
      .getByRole("button")
      .elements()
      .map((button) => button.getAttribute("aria-label"));
  await until(() => expect(names()).toHaveLength(5));
  // The open chats first, then the one that asks.
  expect(names()[1]).toMatch(/^Forest map/);
  expect(names()[2]).toMatch(/^Busy chat, Working/);
  expect(names()[3]).toBe("Question chat, Input");
  await rail.getByRole("button", { name: "Question chat, Input" }).click();
  expect(opened.at(-1)?.place).toBe("here");
  await rail.getByRole("button", { name: "Show chat names" }).click();
  await until(() => expect(sectionOf("harbor")).toBe("active"));
});

it("keeps every row readable in the small window and at phone width", async () => {
  using _server = startServer([
    chat("long", "A name that is far too long to fit beside the word that says what it needs", {
      ...asking("long", "user_input"),
    }),
    chat("harbor", "Harbor map"),
  ]);
  await using _screen = await render(<ListAlone opened={[]} />);
  await until(() => expect(rowOf("long")).toBeTruthy());
  for (const [width, height] of [
    [480, 640],
    [360, 640],
  ] as const) {
    await page.viewport(width, height);
    const list = document.querySelector<HTMLElement>("[data-galaxy-thread-list]")!;
    expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth);
    const row = rowOf("long").getBoundingClientRect();
    expect(row.right).toBeLessThanOrEqual(width);
    const label = page.elementLocator(rowOf("long")).getByText("Input", { exact: true });
    const { right } = label.element().getBoundingClientRect();
    expect(right).toBeLessThanOrEqual(row.right);
  }
});

it("lists unsent chats first and keeps a section closed as it was left", async () => {
  using _server = startServer([chat("harbor", "Harbor map")]);
  const draftId = DraftId.make("draft-harbor");
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId);
  drafts.setPrompt(draftId, "Bells for the tower");
  const opened: Opened[] = [];
  await page.viewport(1280, 800);
  const sections = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>("[data-galaxy-chat-section]"),
      (section) => section.dataset.galaxyChatSection,
    );
  {
    await using _screen = await render(<ListAlone opened={opened} />);
    await until(() => expect(sections()).toEqual(["drafts", "active"]));
    await page.getByText("Bells for the tower").click();
    expect(opened).toEqual([{ chat: { kind: "draft", draftId }, place: "here" }]);
    await page.getByRole("button", { name: /^Active/ }).click();
    await until(() => expect(rowOf("harbor")).toBeNull());
  }
  await using _again = await render(<ListAlone opened={opened} />);
  await until(() => expect(sections()).toEqual(["drafts", "active"]));
  expect(rowOf("harbor")).toBeNull();
  await page.getByRole("button", { name: /^Active/ }).click();
  await until(() => expect(rowOf("harbor")).toBeTruthy());
});

it("regroups live chats once and restores the saved list", async () => {
  using server = startServer([
    chat("tower", "[W4 - SaaS - Tower]", working("tower")),
    chat("map", "[ge] Harbor map", { pinnedAt: ago(5) }),
    chat("note", "Discuss usage limit", { status: "failed", lastError: "Usage limit" }),
    chat("bells", "[Ops] Bells", { status: "failed", lastErrorClass: "usage_limit" }),
    chat("road", "Road map"),
  ]);
  const draft = DraftId.make("draft-river");
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draft);
  drafts.setPrompt(draft, "Unsent river notes");
  const activity = page.getByRole("button", { name: "Activity", exact: true });
  const project = page.getByRole("button", { name: "Project", exact: true });
  const view = (id: string) => {
    expect(document.querySelectorAll(`[data-galaxy-chat="${keyOf(id)}"]`)).toHaveLength(1);
    return rowOf(id).closest<HTMLElement>("[data-chat-view]")?.dataset.chatView;
  };
  let order: string[];
  await page.viewport(1280, 800);
  {
    await using _screen = await render(<ListAlone opened={[]} />);
    await until(() => expect(view("bells")).toBe("limit/"));
    expect(document.body.textContent).toContain("Reset unknown");
    order = idsIn("active");
    await activity.click();
    await until(() => expect(view("tower")).toBe("running/"));
    expect(view("note")).toBe("inactive/");
    server.change("tower", asking("tower", "user_input"));
    await until(() => expect(view("tower")).toBe("input/"));
    (project.element() as HTMLElement).focus();
    await userEvent.keyboard("{Space}");
    await until(() => expect(view("tower")).toBe("input/saas"));
    server.change("tower", {
      title: "[W4 - BPD - Tower]",
      status: "failed",
      activityRunStatus: null,
      activeRunId: null,
      pendingRuntimeRequest: null,
      lastErrorClass: "usage_limit",
      usageLimitResetAt: "2030-01-01T12:00:00.000Z",
      limitRecovery: {
        runId: RunId.make("tower-run"),
        resetAt: "2030-01-01T12:05:00.000Z",
        autoResume: true,
      },
    });
    await until(() => expect(view("tower")).toBe("limit/bpd"));
    expect(document.body.textContent).toContain("Retry");
    expect(document.body.textContent).toContain("Resets");
    await page.viewport(360, 740);
    server.change("tower", working("tower"));
    await until(() => expect(view("tower")).toBe("running/bpd"));
    expect(document.body.textContent).not.toContain("Retry");
  }
  await using _again = await render(<ListAlone opened={[]} />);
  await until(() => expect(view("tower")).toBe("running/bpd"));
  await activity.click();
  await until(() => expect(view("tower")).toBe("all/bpd"));
  expect(view("road")).toBe("all/other");
  await project.click();
  await until(() => expect(idsIn("active")).toEqual(order));
  expect(idsIn("pinned")).toEqual(["map"]);
  expect(document.body.textContent).toContain("Unsent river notes");
});
