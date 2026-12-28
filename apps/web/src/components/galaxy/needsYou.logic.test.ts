import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  finishedUnreadChats,
  holdNeedsYouOrder,
  needsYouChats,
  type NeedsYouHint,
  orderNeedsYou,
} from "./needsYou.logic";

const NOW = Date.parse("2026-12-27T12:00:00.000Z");
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();

type Change = Record<string, unknown> & { readonly source?: Record<string, unknown> };

function chat(id: string, change: Change = {}): EnvironmentThreadShell {
  const { source, ...rest } = change;
  const lineage = rest.lineage ?? {
    rootThreadId: id,
    parentThreadId: null,
    relationshipToParent: null,
  };
  return {
    environmentId: EnvironmentId.make("one"),
    id: ThreadId.make(id),
    title: id,
    archivedAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    settledOverride: null,
    lastVisitedAt: at(100),
    interactionMode: "default",
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingBackgroundTasks: [],
    pendingSubagentRequest: null,
    limitRecovery: null,
    runtime: null,
    updatedAt: at(10),
    latestRun: {
      runId: `${id}-run`,
      status: "completed",
      requestedAt: at(20),
      startedAt: at(20),
      completedAt: at(10),
    },
    ...rest,
    lineage,
    source: {
      lineage,
      activeRunId: null,
      status: "completed",
      pendingRuntimeRequest: null,
      ...source,
    },
  } as unknown as EnvironmentThreadShell;
}

const asks = (kind: string, minutesAgo = 5, more: Record<string, unknown> = {}) => ({
  activeRunId: "run",
  status: "waiting",
  pendingRuntimeRequest: {
    id: "request",
    kind,
    createdAt: DateTime.makeUnsafe(at(minutesAgo)),
    ...more,
  },
});

const helperOf = (parent: string) => ({
  rootThreadId: parent,
  parentThreadId: ThreadId.make(parent),
  relationshipToParent: "subagent",
});

const waiting = (
  threads: ReadonlyArray<EnvironmentThreadShell>,
  confirmed: ReadonlyArray<NeedsYouHint> = [],
) =>
  needsYouChats({
    threads,
    delegatedUnderParent: new Set(),
    nowMs: NOW,
    confirmed: (_ref, hint) => confirmed.includes(hint),
  });

describe("needsYouChats", () => {
  it("lists a chat once, with every reason it waits for", () => {
    const [only, ...rest] = waiting([
      chat("a", { source: asks("user_input"), pendingGuestMessageCount: 2 }),
      chat("quiet"),
    ]);
    expect(rest).toEqual([]);
    expect(only).toMatchObject({ title: "a", parent: null, reasons: ["request", "guest"] });
    expect(only!.since).toBe(NOW - 10 * 60_000);
  });

  it("leaves out what an agent asks its own app", () => {
    expect(waiting([chat("a", { source: asks("dynamic_tool_call") })])).toEqual([]);
  });

  it("keeps a request of a kind this app does not know", () => {
    expect(waiting([chat("a", { source: asks("from_the_future") })])).toHaveLength(1);
  });

  it("shows a helper's approval under the chat it works for", () => {
    const [helper] = waiting([
      chat("parent", { source: { activeRunId: "run", status: "running" } }),
      chat("helper", { lineage: helperOf("parent"), source: asks("command") }),
    ]);
    expect(helper).toMatchObject({ title: "helper", parent: { title: "parent" } });
  });

  it("leaves a helper's question to its working chat until that chat passes it on", () => {
    const helper = chat("helper", { lineage: helperOf("parent"), source: asks("user_input") });
    const parent = (pendingSubagentRequest: string | null) =>
      chat("parent", {
        pendingSubagentRequest,
        source: { activeRunId: "run", status: "running" },
      });
    expect(waiting([parent(null), helper])).toEqual([]);
    expect(waiting([parent("user_input"), helper]).map((entry) => entry.title)).toEqual(["helper"]);
  });

  it("always passes on a helper's private form", () => {
    const helper = chat("helper", {
      lineage: helperOf("parent"),
      source: asks("user_input", 5, { userOnly: true }),
    });
    const parent = chat("parent", { source: { activeRunId: "run", status: "running" } });
    expect(waiting([parent, helper]).map((entry) => entry.title)).toEqual(["helper"]);
  });

  it("lists a plan to start, a usage limit and a failed setup", () => {
    const reasons = waiting([
      chat("plan", { hasActionableProposedPlan: true, interactionMode: "plan" }),
      chat("limit", { runtime: { status: "failed", lastErrorClass: "usage_limit" } }),
      chat("setup", {
        source: { status: "failed", lastErrorCode: "workspace_preparation_failed" },
      }),
    ]).map((entry) => entry.reasons);
    expect(reasons).toEqual([["plan"], ["limit"], ["setup"]]);
  });

  it("leaves out a limit that resumes by itself", () => {
    const limited = chat("limit", {
      runtime: { status: "failed", lastErrorClass: "usage_limit" },
      limitRecovery: { runId: "limit-run", autoResume: true },
    });
    expect(waiting([limited])).toEqual([]);
  });

  it("lists held messages and an ignored stop only once the chat confirms them", () => {
    const threads = [
      chat("held", { source: { handoffBlocked: true } }),
      chat("stop", { source: { activeRunId: "r", latestRunStopRequested: true } }),
    ];
    expect(waiting(threads)).toEqual([]);
    expect(waiting(threads, ["held", "stop"]).map((entry) => entry.reasons)).toEqual([
      ["held"],
      ["stop"],
    ]);
  });

  it("leaves out archived and snoozed chats", () => {
    expect(waiting([chat("a", { archivedAt: at(1), source: asks("command") })])).toEqual([]);
  });
});

describe("finishedUnreadChats", () => {
  const finished = (
    threads: ReadonlyArray<EnvironmentThreadShell>,
    waitingKeys: ReadonlySet<string> = new Set(),
  ) =>
    finishedUnreadChats({
      threads,
      delegatedUnderParent: new Set(),
      waiting: waitingKeys,
      nowMs: NOW,
    }).map(({ title, failed }) => [title, failed]);

  it("lists what ended unread, newest first, without what still works or waits", () => {
    const chats = [
      chat("read", { lastVisitedAt: at(1) }),
      chat("older"),
      chat("newer", {
        latestRun: { runId: "r", status: "completed", requestedAt: at(9), completedAt: at(2) },
      }),
      chat("working", { source: { activeRunId: "r", status: "running" } }),
      chat("waits"),
    ];
    const key = waiting([chat("waits", { source: asks("command") })])[0]!.key;
    expect(finished(chats, new Set([key]))).toEqual([
      ["newer", false],
      ["older", false],
    ]);
  });
});

describe("the order of the list", () => {
  const entry = (key: string, closesAt: number | null, since = 0) => ({ key, closesAt, since });
  const keys = (entries: ReadonlyArray<{ key: string }>) => entries.map(({ key }) => key).join("");

  it("puts what closes soonest first, then what has waited longest", () => {
    expect(
      keys(
        orderNeedsYou([
          entry("d", null, 9),
          entry("b", 50, 1),
          entry("c", null, 3),
          entry("a", 20, 7),
        ]),
      ),
    ).toBe("abcd");
  });

  it("keeps cards where they are while one is filled in, and puts a sooner one in front", () => {
    const ordered = orderNeedsYou([
      entry("a", 90),
      entry("b", 50),
      entry("x", 10),
      entry("z", null),
    ]);
    expect(keys(holdNeedsYouOrder(["a", "b", "gone"], ordered))).toBe("xabz");
  });
});
