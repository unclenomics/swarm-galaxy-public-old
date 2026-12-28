import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import {
  chatKeyOf,
  encodeChatDrag,
  isOwnedBy,
  isWorkerChat,
  liftChatsThatAsk,
  planHiddenChatMigration,
  readChatDrag,
  shownChatTitle,
  workerTicketOf,
} from "./GalaxyChatList.logic";

const HERE = EnvironmentId.make("here");
const AWAY = EnvironmentId.make("away");
const chat = (
  id: string,
  change: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell => ({
  ...makeThreadFixture({ id: ThreadId.make(id), environmentId: HERE, title: id }),
  ...change,
});

describe("worker chats", () => {
  it("reads the ticket from the last bracket of a title made of codes", () => {
    expect(workerTicketOf("[aa][1XX][desktop][1H][AB-012]")).toBe("AB-012");
    expect(workerTicketOf(" [aa] [1XX] [desktop] [AB2-3] ")).toBe("AB2-3");
    expect(workerTicketOf("[aa][3XX][desktop][orch]")).toBeNull();
    expect(workerTicketOf("Look at [AB-012]")).toBeNull();
    expect(workerTicketOf("[AB-012]")).toBeNull();
  });

  it("shows the ticket's name, its number until the name is known, and other titles as they are", () => {
    const names = new Map([["AB-012", "The flooded cellar"]]);
    expect(shownChatTitle("[aa][1XX][desktop][AB-012]", names)).toBe("The flooded cellar");
    expect(shownChatTitle("[aa][1XX][desktop][AB-013]", names)).toBe("AB-013");
    expect(shownChatTitle("[aa][1XX][desktop][AB-012]", undefined)).toBe("AB-012");
    expect(shownChatTitle("Harbor map", names)).toBe("Harbor map");
  });

  it("splits yours from workers", () => {
    const worker = chat("[aa][3XX][desktop][orch]");
    const mine = chat("Harbor map");
    expect(isWorkerChat(worker)).toBe(true);
    expect([worker, mine].filter((thread) => isOwnedBy(thread, "workers"))).toEqual([worker]);
    expect([worker, mine].filter((thread) => isOwnedBy(thread, "yours"))).toEqual([mine]);
    expect([worker, mine].filter((thread) => isOwnedBy(thread, "all"))).toEqual([worker, mine]);
  });
});

it("lifts the chats that ask and keeps a group together", () => {
  const group = { id: "group", name: "Harbor" } as NonNullable<EnvironmentThreadShell["group"]>;
  const threads = [
    chat("one"),
    chat("two", { group }),
    chat("three", { group }),
    chat("four"),
    chat("five"),
  ];
  const lifted = (asking: ReadonlyArray<string>) =>
    liftChatsThatAsk(threads, (thread) => asking.includes(thread.title)).map(({ title }) => title);
  expect(lifted([])).toEqual(["one", "two", "three", "four", "five"]);
  expect(lifted(["five", "three"])).toEqual(["two", "three", "five", "one", "four"]);
});

describe("chats hidden before", () => {
  const key = (id: string, environmentId = HERE) =>
    chatKeyOf({ environmentId, id: ThreadId.make(id) });

  it("settles the ones a computer can take and keeps the ones that have to wait", () => {
    const plan = planHiddenChatMigration({
      hidden: [
        key("open"),
        key("open"),
        key("settled"),
        key("gone"),
        key("far", AWAY),
        "not a key",
      ],
      threads: [chat("open"), chat("settled", { settledOverride: "settled" })],
      writable: new Set([HERE]),
    });
    expect(plan.settle.map(({ threadId }) => threadId)).toEqual(["open"]);
    expect(plan.keep).toEqual([key("far", AWAY)]);
  });
});

it("reads back the chat a drag carries and nothing else", () => {
  const threadRef = { environmentId: HERE, threadId: ThreadId.make("open") };
  expect(JSON.parse(encodeChatDrag(threadRef))).toEqual(threadRef);
  expect(readChatDrag(encodeChatDrag(threadRef))).toEqual(threadRef);
  expect(readChatDrag("{}")).toBeNull();
  expect(readChatDrag("https://example.com")).toBeNull();
});
