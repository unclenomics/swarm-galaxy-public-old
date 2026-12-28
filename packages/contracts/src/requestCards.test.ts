import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { describe, expect, it } from "vite-plus/test";

import {
  OrchestrationV2TurnItem,
  OrchestrationV2UserInputQuestion,
  type OrchestrationV2TurnItem as TurnItem,
} from "./orchestrationV2.ts";

const TurnItemWire = Schema.toCodecJson(OrchestrationV2TurnItem);
const encode = Schema.encodeSync(TurnItemWire);
const decode = Schema.decodeUnknownSync(TurnItemWire);
const now = DateTime.makeUnsafe("2026-06-20T00:00:00.000Z");

const base = {
  id: "item-1",
  threadId: "thread-1",
  runId: "run-1",
  nodeId: "node-1",
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 0,
  status: "waiting",
  title: null,
  startedAt: now,
  completedAt: null,
  updatedAt: now,
} as const;

const form = {
  ...base,
  type: "user_input_request",
  requestId: "request-1",
  toolForm: { server: "Practice", message: "A few details" },
  questions: [
    {
      id: "key",
      header: "Key",
      question: "A few details",
      options: [],
      secret: true,
      valueType: "email",
    },
    {
      id: "targets",
      header: "Targets",
      question: "Where to?",
      options: [{ label: "Web", description: "Web" }],
      multiSelect: true,
      maxSelections: 1,
    },
  ],
} as unknown as TurnItem;

const link = {
  ...base,
  type: "approval_request",
  requestId: "request-2",
  requestKind: "mcp-elicitation",
  prompt: "Connect your account",
  reason: "https://example.com/connect",
  appName: "Practice",
  link: { url: "https://example.com/connect" },
} as unknown as TurnItem;

const privateForm = {
  ...base,
  type: "secret_request",
  label: "PRACTICE_KEY",
  reason: "To practise.",
  secretStatus: "pending",
  expiresAt: "2026-06-20T00:10:00.000Z",
  extendableUntil: "2026-06-20T01:00:00.000Z",
} as unknown as TurnItem;

const without = (value: unknown, ...keys: ReadonlyArray<string>): Record<string, unknown> =>
  Struct.omit(value as Record<string, unknown>, keys);

const decodeOlderQuestion = Schema.decodeUnknownSync(
  OrchestrationV2UserInputQuestion.mapFields(Struct.omit(["secret", "valueType", "maxSelections"])),
);

describe("request cards on the wire", () => {
  it("carries a form, a link and a deadline", () => {
    for (const item of [form, link, privateForm]) expect(decode(encode(item))).toEqual(item);
  });

  it("opens a chat an older server wrote, without the new fields", () => {
    const question = (encode(form) as { questions: ReadonlyArray<unknown> }).questions[0];
    expect(
      decode({
        ...without(encode(form), "toolForm"),
        questions: [without(question, "secret", "valueType")],
      }),
    ).toMatchObject({ type: "user_input_request" });
    expect(decode(without(encode(link), "link"))).toMatchObject({ type: "approval_request" });
    expect(decode(without(encode(privateForm), "expiresAt", "extendableUntil"))).toMatchObject({
      secretStatus: "pending",
    });
  });

  it("reads a kind of value a newer server adds", () => {
    const wire = encode(form) as { questions: ReadonlyArray<object> };
    expect(
      decode({ ...wire, questions: [{ ...wire.questions[0], valueType: "colour", later: 1 }] }),
    ).toMatchObject({ questions: [{ valueType: "colour" }] });
  });

  it("stays a question and an approval to a client that knows only the old fields", () => {
    // Item types are what an older client cannot skip, so the cards add none.
    expect(form.type).toBe("user_input_request");
    expect(link.type).toBe("approval_request");
    const wire = encode(form) as { questions: ReadonlyArray<unknown> };
    expect(decodeOlderQuestion(wire.questions[0])).toEqual({
      id: "key",
      header: "Key",
      question: "A few details",
      options: [],
    });
    expect(decodeOlderQuestion(wire.questions[1])).toEqual({
      id: "targets",
      header: "Targets",
      question: "Where to?",
      options: [{ label: "Web", description: "Web" }],
      multiSelect: true,
    });
    // The address is readable where a client does not know `link`.
    expect(link).toMatchObject({ reason: "https://example.com/connect" });
  });
});
