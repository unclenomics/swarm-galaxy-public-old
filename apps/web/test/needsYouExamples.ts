import {
  EnvironmentId,
  GuestMessageId,
  GuestShareId,
  MessageId,
  NodeId,
  PlanId,
  ProviderThreadId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";

import type {
  RUNTIME_REQUEST_ROLES,
  TURN_ITEM_ROLES,
} from "~/components/galaxy/galaxyRequestPolicy";
import type { NeedsYouReason } from "~/components/galaxy/needsYou.logic";
import type { NeedsYouOther } from "~/components/galaxy/needsYouState";
import { ENVIRONMENT_ID, type FakeThread, threadWithHistory } from "./fakeEnvironment";

type ItemType = OrchestrationV2TurnItem["type"];
type RequestKind = OrchestrationV2RuntimeRequest["kind"];

export const minutesFromNow = (minutes: number) =>
  DateTime.addDuration(DateTime.nowUnsafe(), `${minutes} minutes`);
const iso = (minutes: number) => DateTime.formatIso(minutesFromNow(minutes));

const requestIdOf = (name: string) => RuntimeRequestId.make(`${name}-request`);

/** A chat whose turn runs and waits. `fields` make the row that asks. */
export function waitingChat(
  name: string,
  title: string,
  input: {
    readonly item?: { readonly type: string; readonly [field: string]: unknown };
    readonly kind?: RequestKind;
    readonly userOnly?: boolean;
    readonly change?: Partial<FakeThread>;
    /** Minutes since it asked. */
    readonly since?: number;
  },
): FakeThread {
  const history = threadWithHistory(name, 1);
  const run = {
    ...history.runs[0]!,
    status: "running" as const,
    startedAt: minutesFromNow(-20),
    completedAt: null,
  };
  const { type: _type, ...base } = history.items[1]!;
  const askedAt = minutesFromNow(-(input.since ?? 5));
  const item =
    input.item === undefined
      ? []
      : [
          {
            ...base,
            id: TurnItemId.make(`${name}-item`),
            ordinal: 9,
            status: "waiting",
            startedAt: askedAt,
            updatedAt: askedAt,
            completedAt: null,
            requestId: requestIdOf(name),
            ...input.item,
          } as unknown as OrchestrationV2TurnItem,
        ];
  const { shell, ...change } = input.change ?? {};
  return {
    ...history,
    title,
    runs: [run],
    items: [history.items[0]!, ...item],
    ...(input.kind === undefined || input.userOnly
      ? {}
      : {
          runtimeRequests: [
            {
              id: requestIdOf(name),
              kind: input.kind,
              nodeId: NodeId.make(`${name}-node`),
              providerTurnId: null,
              nativeRequestRef: null,
              status: "pending",
              responseCapability: { type: "live" },
              createdAt: askedAt,
              resolvedAt: null,
            } as unknown as OrchestrationV2RuntimeRequest,
          ],
        }),
    ...change,
    shell: {
      status: "waiting",
      activeRunId: run.id,
      ...(input.kind === undefined
        ? {}
        : {
            pendingRuntimeRequest: {
              id: requestIdOf(name),
              kind: input.kind,
              createdAt: askedAt,
              ...(input.userOnly ? { userOnly: true } : {}),
            } as never,
          }),
      ...shell,
    },
  };
}

/** The same chat once it is answered and works on. */
export const workingAgain = (chat: FakeThread): FakeThread => ({
  ...chat,
  items: chat.items.slice(0, 1),
  runtimeRequests: [],
  shell: { ...chat.shell, status: "running", pendingRuntimeRequest: null },
});

/** A chat at rest, changed by `change`. */
const restingChat = (name: string, title: string, change: Partial<FakeThread>): FakeThread => ({
  ...threadWithHistory(name, 1),
  title,
  ...change,
});

const approval = (kind: RequestKind, title: string, fields: Record<string, unknown>) =>
  waitingChat(`ask-${kind}`, title, {
    kind,
    item: { type: "approval_request", requestKind: kind, ...fields },
  });

export const questionChat = (
  name: string,
  title: string,
  questions: ReadonlyArray<Record<string, unknown>>,
  since?: number,
  change?: Partial<FakeThread>,
) =>
  waitingChat(name, title, {
    kind: "user_input",
    item: { type: "user_input_request", questions },
    ...(since === undefined ? {} : { since }),
    ...(change === undefined ? {} : { change }),
  });

export const oneChoice = {
  id: "colour",
  header: "Colour",
  question: "Which colour should the button have?",
  options: [
    { label: "Blue", description: "Like the rest" },
    { label: "Orange", description: "Stands out" },
  ],
};

export const privateFormChat = (name: string, title: string, minutes = 9) =>
  waitingChat(name, title, {
    kind: "user_input",
    userOnly: true,
    item: {
      type: "secret_request",
      label: "PRACTICE_KEY",
      reason: "Needed to practise.",
      secretStatus: "pending",
      expiresAt: iso(minutes),
      extendableUntil: iso(60),
    },
  });

export const planChat = (name: string, title: string) =>
  restingChat(name, title, {
    shell: { interactionMode: "plan", hasActionableProposedPlan: true },
    projection: {
      thread: { interactionMode: "plan" },
      plans: [
        {
          id: PlanId.make(`${name}-plan`),
          threadId: ThreadId.make(name),
          runId: RunId.make(`${name}-run-0`),
          nodeId: NodeId.make(`${name}-node`),
          status: "active",
          kind: "proposed_plan",
          markdown: "# Move the save button\n\n1. Move it\n2. Test it",
        },
      ],
    },
  });

/**
 * One chat for each kind of request an agent can send. The key is complete on purpose: a kind the
 * protocol adds does not compile until it has an example here.
 */
export const REQUEST_EXAMPLES = {
  command: approval("command", "Clean up the build folder", { prompt: "rm -r build" }),
  "file-read": approval("file-read", "Read the settings", { prompt: "/workspace/settings.json" }),
  "file-change": approval("file-change", "Fix the header", { prompt: "src/header.css" }),
  permission: approval("permission", "Look at the network", {
    prompt: "Use the network for this turn",
  }),
  "mcp-elicitation": approval("mcp-elicitation", "Ask the calendar", {
    appName: "Calendar",
    prompt: "Read this week's events?",
  }),
  user_input: questionChat("ask-user_input", "Pick a colour", [oneChoice]),
  auth_refresh: waitingChat("ask-auth_refresh", "Sign-in ran out", { kind: "auth_refresh" }),
} satisfies Record<
  Exclude<
    RequestKind,
    {
      [K in RequestKind]: (typeof RUNTIME_REQUEST_ROLES)[K] extends "internal" ? K : never;
    }[RequestKind]
  >,
  FakeThread
>;

const withCard = (item: { readonly type: ItemType; readonly [field: string]: unknown }) =>
  waitingChat(`card-${item.type}`, `Card ${item.type}`, {
    kind: "user_input",
    userOnly: true,
    item,
  });

/** One chat for each row that is a card of its own. Complete, like the requests above. */
export const CARD_EXAMPLES = {
  secret_request: privateFormChat("card-secret_request", "Publish to the store"),
  feedback_request: withCard({
    type: "feedback_request",
    preview: {
      kind: "bug",
      subject: "The list jumps",
      expected: "It stays",
      actual: "It jumps",
      workaround: "None",
      trace: null,
    },
    feedbackStatus: "pending",
  }),
  link_request: withCard({
    type: "link_request",
    reason: "To run the tests there.",
    linkStatus: "pending",
  }),
  handoff_request: withCard({
    type: "handoff_request",
    label: "Laptop",
    environmentId: EnvironmentId.make("environment-laptop"),
    handoffStatus: "pending",
  }),
  system_notice: withCard({
    type: "system_notice",
    message: "Calendar needs you to sign in.",
    providerThreadId: ProviderThreadId.make("card-system_notice-provider"),
    mcpSignIn: { server: "Calendar" },
  }),
} satisfies Record<
  {
    [K in ItemType]: (typeof TURN_ITEM_ROLES)[K] extends "card" | "notice" ? K : never;
  }[ItemType],
  FakeThread
>;

/** More shapes of the same kinds, which are drawn differently. */
export const MORE_EXAMPLES = {
  severalChoices: questionChat("ask-several", "Plan the release", [
    { ...oneChoice, id: "days", question: "On which days?", multiSelect: true },
    { id: "why", header: "Why", question: "Anything to add?", options: [], required: false },
  ]),
  toolForm: waitingChat("ask-form", "New project", {
    kind: "user_input",
    item: {
      type: "user_input_request",
      toolForm: { server: "Practice", message: "A few details." },
      questions: [
        { id: "name", header: "Project name", question: "A few details.", options: [] },
        { id: "key", header: "Key", question: "A few details.", options: [], secret: true },
      ],
    },
  }),
  toolLink: waitingChat("ask-link", "Connect the calendar", {
    kind: "mcp-elicitation",
    item: {
      type: "approval_request",
      requestKind: "mcp-elicitation",
      appName: "Calendar",
      prompt: "Connect your account.",
      reason: "https://example.com/connect",
      link: { url: "https://example.com/connect" },
    },
  }),
  newerServer: waitingChat("ask-newer", "From a newer server", {
    kind: "from_the_future" as RequestKind,
    item: {
      type: "system_notice",
      message: "This request needs a newer version.",
      unsupportedRequest: true,
    },
  }),
};

const guestChat = restingChat("guest", "Shared with a guest", {
  shell: { pendingGuestMessageCount: 1 },
  projection: {
    thread: {
      guestShare: {
        id: GuestShareId.make("share"),
        host: "share.example.com",
        createdAt: iso(-60),
        expiresAt: iso(60),
        guestName: "Guest one",
        messages: [
          {
            id: GuestMessageId.make("guest-message"),
            text: "Could it be a little larger?",
            status: "pending",
            submittedAt: iso(-3),
          },
        ],
      },
    },
  },
});

function heldChat(): FakeThread {
  const chat = threadWithHistory("held", 1);
  const messageId = MessageId.make("held-message");
  return {
    ...chat,
    title: "Stopped by hand",
    runs: [
      ...chat.runs,
      {
        ...chat.runs[0]!,
        id: RunId.make("held-run-1"),
        ordinal: 2,
        status: "queued",
        userMessageId: messageId,
        queuePosition: 1,
        queueHeld: true,
        startedAt: null,
        completedAt: null,
      },
    ],
    shell: { handoffBlocked: true },
    projection: {
      messages: [
        {
          id: messageId,
          threadId: chat.id,
          runId: RunId.make("held-run-1"),
          nodeId: null,
          role: "user",
          text: "Also check the footer",
          attachments: [],
          streaming: false,
          createdBy: "user",
          creationSource: "web",
          createdAt: minutesFromNow(-2),
          updatedAt: minutesFromNow(-2),
        } as never,
      ],
    },
  };
}

function setupFailedChat(): FakeThread {
  const chat = threadWithHistory("setup", 1);
  const { type: _type, ...base } = chat.items[1]!;
  return {
    ...chat,
    title: "Try it in a copy",
    runs: [
      {
        ...chat.runs[0]!,
        status: "failed",
        startedAt: null,
        workspacePreparation: { type: "worktree", baseRef: "main" } as never,
      },
    ],
    items: [
      chat.items[0]!,
      {
        ...base,
        type: "error",
        status: "failed",
        failure: {
          class: "unknown",
          message: "No space left.",
          code: "workspace_preparation_failed",
        },
      } as unknown as OrchestrationV2TurnItem,
    ],
    shell: { status: "failed", lastErrorCode: "workspace_preparation_failed" },
  };
}

/** One chat for each reason a chat waits. */
export const REASON_EXAMPLES = {
  request: questionChat("reason-request", "Pick a size", [
    { ...oneChoice, question: "Which size?" },
  ]),
  guest: guestChat,
  action: restingChat("action", "Install it on the phone", {
    shell: {
      pendingBackgroundTasks: [
        {
          taskId: "phone",
          kind: "background_task",
          description: "Unlock the phone on the desk",
          needsUserAction: true,
        } as never,
      ],
    },
  }),
  plan: planChat("plan", "Tidy the toolbar"),
  limit: restingChat("limit", "Long refactor", {
    runs: threadWithHistory("limit", 1).runs.map((run) => ({ ...run, status: "failed" as const })),
    shell: {
      status: "failed",
      lastErrorClass: "usage_limit",
      usageLimitResetAt: iso(90),
      latestRunCompletedAt: minutesFromNow(-8),
    } as never,
  }),
  held: heldChat(),
  stop: waitingChat("stop", "Does not stop", {
    item: {
      type: "run_interrupt_request",
      status: "running",
      unresponsiveAt: minutesFromNow(-1),
    },
    change: { shell: { status: "running", latestRunStopRequested: true } },
  }),
  setup: setupFailedChat(),
} satisfies Record<NeedsYouReason, FakeThread>;

const waits = { closesAt: null, since: 0 };

/** One of each thing that waits outside any chat. */
export const OTHER_EXAMPLES = {
  "worker-question": {
    ...waits,
    type: "worker-question",
    key: "worker:example",
    question: {
      key: "worker:example",
      task: "AB-12",
      ask: "Which music should the last level have?",
      options: [
        { label: "The slow one", consequence: "It is ready now" },
        { label: "The fast one", consequence: "Takes a day longer" },
      ],
      recommendation: "The slow one",
      steps: ["Listen to both"],
      verify: null,
      token: "example",
      closesAt: 0,
    },
  },
  "workflow-question": {
    ...waits,
    type: "workflow-question",
    key: "workflow:example",
    environmentId: ENVIRONMENT_ID,
    question: {
      runId: "run",
      name: "release",
      request: {
        title: "Release it?",
        choices: ["Yes", "Not yet"],
        choiceDetails: [{ value: "Not yet", description: "Says why", requireReason: true }],
        data: { body: "Two fixes." },
        links: [{ label: "The changes", url: "https://example.com/changes" }],
      },
      askedAt: "2026-01-01T00:00:00.000Z",
      thread: null,
    },
  },
  "agent-sign-in": {
    ...waits,
    type: "agent-sign-in",
    key: "agent:example",
    environmentId: ENVIRONMENT_ID,
    instanceId: ProviderInstanceId.make("codex"),
    agent: "Practice agent",
    action: {
      elicitationId: "login",
      url: "https://accounts.example.com/login",
      message: "Continue in your browser.",
      expiresAt: iso(10),
    },
  },
  "provider-sign-in": {
    ...waits,
    type: "provider-sign-in",
    key: "sign-in:example",
    environmentId: ENVIRONMENT_ID,
    environmentLabel: "Laptop",
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    provider: "Codex",
    reason: "signed-out",
    endsAt: null,
  },
  device: {
    ...waits,
    type: "device",
    key: "access:device",
    environmentId: ENVIRONMENT_ID,
    environmentLabel: "Desktop",
    id: "device",
    request: { verificationCode: "AAAA-1111", client: { label: "A phone" } } as never,
  },
  "host-request": {
    ...waits,
    type: "host-request",
    key: "host:example",
    accountId: "account",
    request: { requestId: "example", reported: { hostName: "new-server" } } as never,
  },
  computer: { ...waits, type: "computer", key: "access:computer", name: "Laptop" },
  "ssh-password": { ...waits, type: "ssh-password", key: "ssh:example", target: "me@server" },
  "worktree-commands": {
    ...waits,
    type: "worktree-commands",
    key: "worktree:1",
    project: "Practice",
  },
  "relay-install": { ...waits, type: "relay-install", key: "relay:1", version: "1.0.0" },
} satisfies { readonly [T in NeedsYouOther["type"]]: Extract<NeedsYouOther, { type: T }> };
