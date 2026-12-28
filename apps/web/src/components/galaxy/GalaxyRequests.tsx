import { useAtomValue } from "@effect/atom-react";
import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  formFieldProblemMessage,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import type { EnvironmentThreadShell, ThreadStructure } from "@t3tools/client-runtime/state/models";
import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { threadLimitNoticeResetAt } from "@t3tools/client-runtime/state/thread-execution";
import {
  derivePendingThreadRequests,
  fullAccessOverrideExplanation,
  seedUserInputDraftAnswers,
  splitRequestCards,
  type ThreadPendingApproval,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import { workspacePreparationRetryRunIds } from "@t3tools/client-runtime/state/turn-item-presentation";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { CommandId, type MessageId, type RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  OrchestrationV2DispatchCommandError,
  type OrchestrationV2PlanArtifact,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { proposedPlanTitle } from "@t3tools/shared/proposedPlanText";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { part, plural, useGT, useMessages } from "gt-react";
import { createContext, type ReactNode, use, useId, useRef, useState } from "react";

import { environmentCatalog } from "../../connection/catalog";
import type { MessageResolver } from "../../i18n/messages";
import { useNowAfter } from "../../hooks/useDeadline";
import { useClientSettings } from "../../hooks/useSettings";
import { newMessageId, randomUUID } from "../../lib/utils";
import { PLAN_IMPLEMENTATION_PROMPT_PREFIX } from "../../proposedPlan";
import {
  useQuietThreadShell,
  useThreadError,
  useThreadStatus,
  useThreadStructureValue,
} from "../../state/entities";
import { useEnvironmentConnected } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { ApprovalText } from "../chat/ApprovalText";
import { ComposerPendingApprovalActions } from "../chat/ComposerPendingApprovalActions";
import { FeedbackRequestCard } from "../chat/FeedbackRequestCard";
import { GuestPendingMessages } from "../chat/GuestShareControls";
import { HandoffRequestCard } from "../chat/HandoffRequestCard";
import { LinkRequestCard } from "../chat/LinkRequestCard";
import { McpSignInCard } from "../chat/McpSignInCard";
import { ProposedPlanCard } from "../chat/ProposedPlanCard";
import { askBeforeClosingPrivateForm, privateFormIsOpen } from "../chat/privateFormGuard";
import { PushHooksApprovalDetails } from "../chat/PushHooksApprovalDetails";
import { SecretRequestCard } from "../chat/SecretRequestCard";
import { ToolFormCard, ToolLinkCard } from "../chat/ToolRequestCard";
import { useUsageLimitRecoveryBannerItem } from "../chat/UsageLimitRecoveryBanner";
import { useForceStopThread } from "../chat/useForceStopThread";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { isApproval, needsNewerApp, runtimeRequestRole } from "./galaxyRequestPolicy";
import type { NeedsYouChat } from "./needsYou.logic";

type CardItem = Extract<
  OrchestrationV2TurnItem,
  { type: "secret_request" | "feedback_request" | "handoff_request" | "link_request" }
>;
type SignInNotice = Extract<OrchestrationV2TurnItem, { type: "system_notice" }>;
type ProposedPlan = Extract<OrchestrationV2PlanArtifact, { kind: "proposed_plan" }>;

const QUIET = { reportFailure: false, reportDefect: false } as const;

function cardIsPending(item: CardItem): boolean {
  switch (item.type) {
    case "secret_request":
      return item.secretStatus === "pending";
    case "feedback_request":
      return item.feedbackStatus === "pending";
    case "handoff_request":
      return item.handoffStatus === "pending";
    case "link_request":
      return item.linkStatus === "pending";
  }
}

/**
 * What one chat asks, read from its own records and not from the rows on screen: a long chat drops
 * its older rows, and a request in one of them still waits.
 */
export function selectChatRequests(structure: ThreadStructure | null) {
  if (structure === null) return null;
  const { composer, forms, links } = splitRequestCards(derivePendingThreadRequests(structure));
  const latestRunId = structure.runs.reduce<ThreadStructure["runs"][number] | null>(
    (latest, run) =>
      run.status !== "queued" && run.ordinal > (latest?.ordinal ?? -1) ? run : latest,
    null,
  )?.id;
  // Writing in the chat again moves past a card its agent did not wait for.
  const writtenAt = structure.turnItems.reduce(
    (latest, item) =>
      item.type === "user_message" && item.createdBy === "user"
        ? Math.max(latest, DateTime.toEpochMillis(item.startedAt ?? item.updatedAt))
        : latest,
    0,
  );
  const cards: CardItem[] = [];
  const signIns: SignInNotice[] = [];
  const approvals = composer.approvals.filter((request) => isApproval(request.requestKind));
  let unknown = approvals.length < composer.approvals.length;
  for (const row of structure.turnItems) {
    const item = row as OrchestrationV2TurnItem;
    if (item.threadId !== structure.thread.id) continue;
    if (needsNewerApp(row)) {
      unknown ||= item.runId === latestRunId;
      continue;
    }
    switch (item.type) {
      case "secret_request":
        if (item.status === "waiting" && cardIsPending(item)) cards.push(item);
        break;
      case "feedback_request":
      case "handoff_request":
      case "link_request":
        if (
          cardIsPending(item) &&
          DateTime.toEpochMillis(item.startedAt ?? item.updatedAt) >= writtenAt
        ) {
          cards.push(item);
        }
        break;
      case "system_notice":
        if (item.mcpSignIn && item.providerThreadId && item.runId === latestRunId) {
          signIns.push(item);
        }
        break;
    }
  }
  const plan = structure.plans.findLast(
    (candidate): candidate is ProposedPlan =>
      candidate.kind === "proposed_plan" && candidate.status === "active",
  );
  return {
    approvals,
    questions: composer.userInputs,
    forms,
    links,
    cards,
    signIns,
    unknown,
    signInAgain: structure.runtimeRequests.some(
      (request) => request.status === "pending" && runtimeRequestRole(request.kind) === "sign-in",
    ),
    plan: plan ?? null,
    failedSetups: [...workspacePreparationRetryRunIds(structure.runs, structure.turnItems)],
  };
}

type ChatRequestsValue = NonNullable<ReturnType<typeof selectChatRequests>>;

/** One request of a card, below the card's own heading. */
function Ask({ children, label }: { readonly children: ReactNode; readonly label: string }) {
  return (
    <section aria-label={label} data-needs-you-ask="" className="grid min-w-0 gap-2 wrap-anywhere">
      {children}
    </section>
  );
}

function AskText({ children }: { readonly children: string }) {
  return (
    <p dir="auto" className="whitespace-pre-line">
      {children}
    </p>
  );
}

function Actions({ children }: { readonly children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-1.5">{children}</div>;
}

/** Tells the list that the user answers this card, or that it did not get through. */
export const AnsweringContext = createContext<(answering: boolean) => void>(() => {});

/** A send that asked the user first and was called off. */
const CALLED_OFF = { _tag: "CalledOff" } as const;

/**
 * One answer at a time. A sent one stays locked until the server says it is answered, also between
 * its reply and the change that follows. A failure is told in general words: its cause can hold
 * what was typed.
 */
export function useReply(enabled: boolean) {
  const gt = useGT();
  const lock = useRef(false);
  const onAnswering = use(AnsweringContext);
  const [phase, setPhase] = useState<"ready" | "sending" | "sent" | "failed">("ready");
  const submit = async (
    command: () => Promise<{ readonly _tag: string }>,
    options: { readonly stay?: boolean } = {},
  ) => {
    if (!enabled || lock.current) return;
    lock.current = true;
    setPhase("sending");
    if (options.stay !== true) onAnswering(true);
    const outcome = await command().then(
      (result) => result._tag,
      () => "Failure",
    );
    const succeeded = outcome === "Success";
    if (!succeeded) onAnswering(false);
    if (!succeeded || options.stay === true) lock.current = false;
    if (outcome === CALLED_OFF._tag) setPhase("ready");
    else setPhase(succeeded ? (options.stay === true ? "ready" : "sent") : "failed");
  };
  const notice =
    phase === "failed" ? (
      <p role="alert" className="text-destructive-foreground">
        {gt`That did not get through. Check the connection and try again.`}
      </p>
    ) : phase === "sent" ? (
      <p role="status" className="text-muted-foreground">
        {gt`Sent. Waiting for the chat to go on…`}
      </p>
    ) : null;
  return { submit, busy: phase === "sending" || phase === "sent", notice };
}

function ApprovalAsk({
  thread,
  request,
  enabled,
}: {
  readonly thread: ScopedThreadRef;
  readonly request: ThreadPendingApproval;
  readonly enabled: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const respond = useOrchestrationCommand(threadEnvironment.respondToApproval, QUIET);
  // Nobody can judge a request that does not say what it is for.
  const described = Boolean(
    request.detail?.trim() || request.pushHooks || request.appName || request.reason?.trim(),
  );
  const supported =
    request.responseCapability === "live" && request.options?.length !== 0 && described;
  const [feedback, setFeedback] = useState("");
  const { submit, busy, notice } = useReply(enabled && supported);
  const asks: Readonly<Record<ThreadPendingApproval["requestKind"], string>> = {
    command: gt`Wants to run a command.`,
    "file-read": gt`Wants to read files.`,
    "file-change": gt`Wants to change files.`,
    permission: gt`Wants permission to go on.`,
    "mcp-elicitation": gt`A connected tool asks you to agree.`,
  };
  return (
    <Ask label={gt`Approval`}>
      <p>
        {request.appName
          ? gt`${{ app: request.appName }} asks you to agree.`
          : asks[request.requestKind]}
      </p>
      {request.pushHooks ? (
        <PushHooksApprovalDetails pushHooks={request.pushHooks} />
      ) : request.detail ? (
        <ApprovalText text={request.detail} label={gt`Requested action`} />
      ) : null}
      {request.reason ? <AskText>{request.reason}</AskText> : null}
      {request.fullAccessOverride ? (
        <p className="text-muted-foreground">
          {fullAccessOverrideExplanation(request.fullAccessOverride, m)}
        </p>
      ) : null}
      {request.options?.map((option) =>
        option.warning ? (
          <p key={option.decision} className="text-warning-foreground">
            {option.label} · {option.warning}
          </p>
        ) : null,
      )}
      {supported ? (
        <>
          {request.supportsFeedback ? (
            <Textarea
              size="sm"
              rows={1}
              aria-label={gt`What to do instead, if you decline`}
              placeholder={gt`If you decline: what to do instead`}
              disabled={!enabled || busy}
              value={feedback}
              onChange={(event) => setFeedback(event.currentTarget.value)}
            />
          ) : null}
          <Actions>
            <ComposerPendingApprovalActions
              environmentId={thread.environmentId}
              requestId={request.requestId}
              options={request.options}
              isResponding={busy}
              canRespond={enabled}
              onRespondToApproval={(requestId, decision) =>
                submit(() =>
                  respond({
                    environmentId: thread.environmentId,
                    input: {
                      threadId: thread.threadId,
                      requestId,
                      decision,
                      ...(decision === "decline" && request.supportsFeedback && feedback.trim()
                        ? { feedback: feedback.trim() }
                        : {}),
                    },
                  }),
                )
              }
            />
          </Actions>
        </>
      ) : (
        <p className="text-muted-foreground">
          {gt`This one can no longer be approved here. Open the chat and ask again.`}
        </p>
      )}
      {notice}
    </Ask>
  );
}

/** A plain question. One that asks for a secret is a form and never gets here. */
function QuestionAsk({
  thread,
  request,
  enabled,
  hasNext,
}: {
  readonly thread: ScopedThreadRef;
  readonly request: ThreadPendingUserInput;
  readonly enabled: boolean;
  readonly hasNext: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const respond = useOrchestrationCommand(threadEnvironment.respondToUserInput, QUIET);
  const dismiss = useOrchestrationCommand(threadEnvironment.dismissUserInput, QUIET);
  const { questions, requestId } = request;
  const supported =
    (request.responseCapability === "live" || request.responseCapability === "message") &&
    questions.length > 0 &&
    questions.every(
      (question) => question.options.length > 0 || question.allowCustomAnswer !== false,
    );
  const { submit, busy, notice } = useReply(enabled && supported);
  const [drafts, setDrafts] = useState<Record<string, PendingUserInputDraftAnswer>>({});
  const answers = seedUserInputDraftAnswers(questions, drafts);
  const result = buildPendingUserInputAnswers(questions, answers);
  const scope = { threadId: thread.threadId, requestId };
  const disabled = !enabled || busy || !supported;
  const send = (built: ReturnType<typeof buildPendingUserInputAnswers>) => {
    if (built === null) return;
    void submit(() =>
      respond({ environmentId: thread.environmentId, input: { ...scope, answers: built } }),
    );
  };
  const [only] = questions;
  // One plain choice is answered by its button. Anything longer is filled in first.
  const quick =
    questions.length === 1 &&
    only !== undefined &&
    !only.multiSelect &&
    only.options.length > 0 &&
    only.options.every((option) => !option.preview);
  const answerLabel = hasNext ? gt`Answer and go to next` : gt`Send answer`;
  return (
    <Ask label={gt`Question`}>
      {questions.map((question, index) => {
        const draft = Object.hasOwn(answers, question.id) ? answers[question.id] : undefined;
        const update = (value: PendingUserInputDraftAnswer) =>
          setDrafts({ ...drafts, [question.id]: value });
        return (
          <fieldset key={question.id} className="grid min-w-0 gap-1.5" disabled={disabled}>
            <legend className="mb-1.5 w-full" dir="auto">
              {question.question}
              {question.required === false ? (
                <span className="text-muted-foreground"> {gt`(optional)`}</span>
              ) : null}
            </legend>
            {question.multiSelect ? (
              <p className="text-muted-foreground">
                {[
                  question.minSelections === undefined
                    ? null
                    : formFieldProblemMessage("selections", question, m),
                  question.maxSelections === undefined
                    ? null
                    : formFieldProblemMessage("tooManySelections", question, m),
                ]
                  .filter((limit) => limit !== null)
                  .join(" ") || gt`Choose all that apply.`}
              </p>
            ) : null}
            {quick ? (
              <Actions>
                {question.options.map((option, position) => (
                  <Button
                    key={option.value ?? option.label}
                    size="sm-multiline"
                    variant={position === 0 ? "default" : "outline"}
                    aria-description={
                      option.description === option.label ? undefined : option.description
                    }
                    onClick={() =>
                      send(
                        buildPendingUserInputAnswers(questions, {
                          [question.id]: togglePendingUserInputOptionSelection(
                            question,
                            undefined,
                            option.value ?? option.label,
                          ),
                        }),
                      )
                    }
                  >
                    <span dir="auto">{option.label}</span>
                  </Button>
                ))}
              </Actions>
            ) : (
              question.options.map((option) => {
                const value = option.value ?? option.label;
                return (
                  <label
                    key={value}
                    className="flex min-w-0 cursor-pointer items-start gap-2 rounded-xs border border-(--line-strong) bg-(--bg-well) p-2 focus-within:ring-1 focus-within:ring-(--accent-65) focus-within:ring-inset has-checked:border-(--accent-60) has-checked:bg-(--accent-15)"
                  >
                    <input
                      className="mt-0.5 shrink-0 accent-(--accent-65)"
                      name={`${id}-${index}`}
                      type={question.multiSelect ? "checkbox" : "radio"}
                      checked={isPendingUserInputOptionSelected(question, draft, value)}
                      onChange={() =>
                        update(togglePendingUserInputOptionSelection(question, draft, value))
                      }
                    />
                    <span className="grid min-w-0 gap-0.5">
                      <span dir="auto">{option.label}</span>
                      {option.description && option.description !== option.label ? (
                        <span className="text-muted-foreground" dir="auto">
                          {option.description}
                        </span>
                      ) : null}
                      {option.preview ? (
                        <span
                          className="max-h-40 overflow-auto whitespace-pre-wrap text-muted-foreground"
                          dir="auto"
                        >
                          {option.preview}
                        </span>
                      ) : null}
                    </span>
                  </label>
                );
              })
            )}
            {question.allowCustomAnswer !== false ? (
              <Textarea
                size="sm"
                rows={1}
                aria-label={gt`Your own words: ${{ question: question.question }}`}
                placeholder={
                  question.options.length > 0 ? gt`Or in your own words` : gt`Your answer`
                }
                autoComplete="off"
                value={draft?.customAnswer ?? ""}
                onChange={(event) =>
                  update(
                    setPendingUserInputCustomAnswer(question, draft, event.currentTarget.value),
                  )
                }
              />
            ) : null}
          </fieldset>
        );
      })}
      {!supported ? (
        <p className="text-muted-foreground">
          {gt`This question can no longer be answered here. Open the chat and ask again.`}
        </p>
      ) : (
        <Actions>
          {/* With one plain choice the buttons above send. This one is for the words typed. */}
          {quick && result === null ? null : (
            <Button
              size="sm"
              variant={quick ? "outline" : "default"}
              disabled={disabled || result === null}
              onClick={() => send(result)}
            >
              {answerLabel}
            </Button>
          )}
          {request.dismissible ? (
            <Button
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() =>
                void submit(() => dismiss({ environmentId: thread.environmentId, input: scope }))
              }
            >
              {gt`Dismiss`}
            </Button>
          ) : null}
        </Actions>
      )}
      {notice}
    </Ask>
  );
}

function CardAsk({ thread, item }: { readonly thread: ScopedThreadRef; readonly item: CardItem }) {
  const { environmentId } = thread;
  switch (item.type) {
    // T3's own card. What is typed goes from it straight to T3's safe store.
    case "secret_request":
      return <SecretRequestCard environmentId={environmentId} item={item} visibility="local" />;
    case "feedback_request":
      return <FeedbackRequestCard environmentId={environmentId} item={item} visibility="local" />;
    case "link_request":
      return <LinkRequestCard environmentId={environmentId} item={item} visibility="local" />;
    case "handoff_request":
      return <HandoffRequestCard environmentId={environmentId} item={item} visibility="local" />;
  }
}

interface MessageIds {
  readonly messageId: MessageId;
  readonly commandId: CommandId;
}
const newMessageIds = (): MessageIds => ({
  messageId: newMessageId(),
  commandId: CommandId.make(randomUUID()),
});

const isRejected = Schema.is(OrchestrationV2DispatchCommandError);
/** The server said no. Any other failure can mean it said yes and the reply was lost. */
const wasRejected = (result: AtomCommandResult<unknown, unknown>) =>
  result._tag === "Failure" && isRejected(squashAtomCommandFailure(result));

/**
 * The start of each plan that has not come through yet. A second press sends the same command, which
 * the server runs once. Kept here because the card goes when the list closes.
 */
const planStarts = new Map<string, MessageIds>();

/**
 * A message that reaches the running turn closes the private form its agent waits on. So with one
 * open the user chooses: send now, let the message wait, or `null` for neither.
 */
async function dispatchModeAround(
  thread: ScopedThreadRef,
  m: MessageResolver,
): Promise<"auto" | "queue" | null> {
  if (!privateFormIsOpen(thread)) return "auto";
  const choice = await askBeforeClosingPrivateForm(m);
  return choice === "dismissed" ? null : choice === "keep" ? "queue" : "auto";
}

function PlanAsk({
  shell,
  thread,
  plan,
  enabled,
  onOpenChat,
}: {
  readonly shell: EnvironmentThreadShell;
  readonly thread: ScopedThreadRef;
  readonly plan: ProposedPlan;
  readonly enabled: boolean;
  readonly onOpenChat: () => void;
}) {
  const gt = useGT();
  const [reading, setReading] = useState(false);
  const setMode = useOrchestrationCommand(threadEnvironment.setInteractionMode, QUIET);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, QUIET);
  const { submit, busy, notice } = useReply(enabled);
  const { environmentId, threadId } = thread;
  // A chat left in plan mode would only plan again, so it goes back to work first.
  const start = async () => {
    const mode = await setMode({ environmentId, input: { threadId, interactionMode: "default" } });
    if (mode._tag !== "Success") return mode;
    const key = `${environmentId}:${threadId}:${plan.id}`;
    const { messageId, commandId } = planStarts.get(key) ?? newMessageIds();
    planStarts.set(key, { messageId, commandId });
    const result = await startTurn({
      environmentId,
      input: {
        commandId,
        threadId,
        sourceProposedPlan: { threadId, planId: plan.id },
        message: {
          messageId,
          role: "user",
          text: `${PLAN_IMPLEMENTATION_PROMPT_PREFIX}${plan.markdown.trim()}`,
          attachments: [],
        },
        runtimeMode: shell.runtimeMode,
        interactionMode: "default",
        dispatchMode: "start",
      },
    });
    if (result._tag === "Success" || wasRejected(result)) planStarts.delete(key);
    return result;
  };
  return (
    <Ask label={gt`Plan ready`}>
      <p dir="auto">{proposedPlanTitle(plan.markdown) ?? gt`The plan is ready.`}</p>
      {reading ? (
        <ProposedPlanCard
          planMarkdown={plan.markdown}
          environmentId={environmentId}
          threadRef={thread}
          cwd={shell.worktreePath ?? undefined}
          workspaceRoot={undefined}
        />
      ) : null}
      <Actions>
        <Button size="sm" disabled={!enabled || busy} onClick={() => void submit(start)}>
          {gt`Start the work`}
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={onOpenChat}>
          {gt`Ask for changes`}
        </Button>
        <Button
          size="sm"
          variant="outline"
          aria-expanded={reading}
          onClick={() => setReading(!reading)}
        >
          {reading ? gt`Hide it` : gt`Read it`}
        </Button>
      </Actions>
      {notice}
    </Ask>
  );
}

function LimitAsk({
  shell,
  runId,
  onOpenChat,
}: {
  readonly shell: EnvironmentThreadShell;
  readonly runId: RunId;
  readonly onOpenChat: () => void;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const update = useOrchestrationCommand(threadEnvironment.updateMetadata, QUIET);
  const nowMs = useNowAfter(shell.snoozedUntil === null ? null : Date.parse(shell.snoozedUntil));
  const resetAt = threadLimitNoticeResetAt(shell, nowMs);
  const limit = useUsageLimitRecoveryBannerItem({
    runId,
    errorCode: shell.runtime?.lastErrorCode ?? null,
    resetAt,
    isRetry: resetAt !== (shell.runtime?.usageLimitResetAt ?? null),
    stoppedAt: shell.latestRun?.completedAt ?? shell.latestRun?.requestedAt ?? shell.updatedAt,
    settled: shell.settledOverride === "settled",
    requestPending: false,
    recovery: shell.limitRecovery ?? null,
    snoozedUntil: shell.snoozedUntil,
    timestampFormat,
    onChange: async (limitRecovery) => {
      const result = await update({
        environmentId: shell.environmentId,
        input: { threadId: shell.id, limitRecovery },
      });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    },
  });
  if (limit === null) return null;
  return (
    <Ask label={gt`Usage limit`}>
      <div>
        <p>{limit.title}</p>
        <div className="text-muted-foreground">{limit.description}</div>
      </div>
      <Actions>
        {limit.actions}
        <Button size="sm" variant="outline" onClick={onOpenChat}>
          {gt`Switch model`}
        </Button>
      </Actions>
    </Ask>
  );
}

function HeldAsk({
  thread,
  enabled,
  onOpenChat,
}: {
  readonly thread: ScopedThreadRef;
  readonly enabled: boolean;
  readonly onOpenChat: () => void;
}) {
  const gt = useGT();
  const queue = useAtomValue(environmentThreadDetails.queueWorkflowAtom(thread));
  const resume = useOrchestrationCommand(threadEnvironment.resumeThreadQueue, QUIET);
  const cancel = useOrchestrationCommand(threadEnvironment.cancelQueuedRun, QUIET);
  const { submit, busy, notice } = useReply(enabled);
  if (!queue?.isHeld || queue.queuedRuns.length === 0) return null;
  const { environmentId, threadId } = thread;
  return (
    <Ask label={gt`Held messages`}>
      <p>
        {gt`${plural(
          { count: queue.queuedRuns.length },
          {
            one: part`${{ count: queue.queuedRuns.length }} message never went out.`,
            other: part`${{ count: queue.queuedRuns.length }} messages never went out.`,
          },
        )}`}
      </p>
      <ul className="grid gap-1">
        {queue.queuedRuns.map(({ run, text }) => (
          <li
            key={run.id}
            className="flex min-w-0 items-start gap-2 rounded-xs bg-(--bg-well) px-2 py-1"
          >
            <span className="line-clamp-3 min-w-0 flex-1" dir="auto">
              {text}
            </span>
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={!enabled || busy}
              aria-label={gt`Remove this message: ${{ text }}`}
              onClick={() =>
                void submit(() => cancel({ environmentId, input: { threadId, runId: run.id } }), {
                  stay: true,
                })
              }
            >
              {gt`Remove`}
            </Button>
          </li>
        ))}
      </ul>
      <Actions>
        <Button
          size="sm"
          disabled={!enabled || busy || !queue.canSendNow}
          onClick={() => void submit(() => resume({ environmentId, input: { threadId } }))}
        >
          {gt`Send now`}
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={onOpenChat}>
          {gt({ context: "change a message that waits to be sent" })`Edit`}
        </Button>
      </Actions>
      {notice}
    </Ask>
  );
}

function StopAsk({ thread }: { readonly thread: ScopedThreadRef }) {
  const gt = useGT();
  const stop = useAtomValue(environmentThreadDetails.runStopAtom(thread));
  const force = useForceStopThread(thread.environmentId);
  if (stop?.state !== "unresponsive") return null;
  return (
    <Ask label={gt`Stop is not working`}>
      <p>{gt`The agent does not react to Stop.`}</p>
      {force.canForceStop ? (
        <Actions>
          <Button
            size="sm"
            disabled={force.stoppingThreadId !== null}
            onClick={() => void force.forceStopThread(thread.threadId, stop.runId)}
          >
            {gt`Force stop`}
          </Button>
        </Actions>
      ) : (
        <p className="text-muted-foreground">{gt`This connection cannot force it to stop.`}</p>
      )}
    </Ask>
  );
}

function UserWorkAsk({
  shell,
  enabled,
}: {
  readonly shell: EnvironmentThreadShell;
  readonly enabled: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, QUIET);
  const { submit, busy, notice } = useReply(enabled);
  const ids = useRef<MessageIds | null>(null);
  const tell = async () => {
    const dispatchMode = await dispatchModeAround(
      { environmentId: shell.environmentId, threadId: shell.id },
      m,
    );
    if (dispatchMode === null) return CALLED_OFF;
    const { messageId, commandId } = (ids.current ??= newMessageIds());
    const result = await startTurn({
      environmentId: shell.environmentId,
      input: {
        commandId,
        threadId: shell.id,
        message: {
          messageId,
          role: "user",
          text: gt`I did it. Check it and go on.`,
          attachments: [],
        },
        runtimeMode: shell.runtimeMode,
        interactionMode: shell.interactionMode,
        dispatchMode,
      },
    });
    if (wasRejected(result)) ids.current = null;
    return result;
  };
  const tasks = shell.pendingBackgroundTasks.filter((task) => task.needsUserAction === true);
  return (
    <Ask label={gt`Only you can do this`}>
      <p>{gt`The agent waits for something only you can do outside the app.`}</p>
      {tasks.map((task) =>
        task.description ? <AskText key={task.taskId}>{task.description}</AskText> : null,
      )}
      <Actions>
        <Button size="sm" disabled={!enabled || busy} onClick={() => void submit(tell)}>
          {gt`I did it`}
        </Button>
      </Actions>
      {notice}
    </Ask>
  );
}

function SetupAsk({
  thread,
  runId,
  enabled,
}: {
  readonly thread: ScopedThreadRef;
  readonly runId: RunId;
  readonly enabled: boolean;
}) {
  const gt = useGT();
  const retry = useOrchestrationCommand(threadEnvironment.retryWorkspacePreparation, QUIET);
  const { submit, busy, notice } = useReply(enabled);
  return (
    <Ask label={gt`Setup failed`}>
      <p>{gt`The copy of the code could not be made, so your message has not started.`}</p>
      <Actions>
        <Button
          size="sm"
          disabled={!enabled || busy}
          onClick={() =>
            void submit(() =>
              retry({
                environmentId: thread.environmentId,
                input: { threadId: thread.threadId, runId },
              }),
            )
          }
        >
          {gt`Try again`}
        </Button>
      </Actions>
      {notice}
    </Ask>
  );
}

/** What of the chat's own records is on the card, by reason. */
const hasRequest = (value: ChatRequestsValue) =>
  value.approvals.length +
    value.questions.length +
    value.forms.length +
    value.links.length +
    value.cards.length +
    value.signIns.length >
    0 ||
  value.unknown ||
  value.signInAgain;

/** Everything one chat waits for, answered here without opening it. */
export function ChatRequests({
  chat,
  hasNext,
  onOpenChat,
}: {
  readonly chat: NeedsYouChat;
  /** Another card waits after this one. */
  readonly hasNext: boolean;
  readonly onOpenChat: () => void;
}) {
  const gt = useGT();
  const { ref: thread, reasons } = chat;
  const { environmentId, threadId } = thread;
  const shell = useQuietThreadShell(thread);
  const value = useThreadStructureValue(thread, selectChatRequests);
  const connected = useEnvironmentConnected(environmentId);
  const live = useThreadStatus(thread) === "live";
  const failed = useThreadError(thread) !== null;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const reconnect = useAtomCommand(environmentCatalog.retryNow, QUIET);
  const enabled = connected && live && !failed && canOperate;
  if (shell === null) return null;
  const has = (reason: NeedsYouChat["reasons"][number]) => reasons.includes(reason);
  return (
    <>
      {!connected || failed ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2">
          <p>
            {connected
              ? gt`This chat could not load.`
              : gt`Its computer is not connected. You can answer once it is back.`}
          </p>
          <Button size="sm" variant="outline" onClick={() => void reconnect(environmentId)}>
            {gt`Reconnect`}
          </Button>
        </div>
      ) : value === null ? (
        <p role="status" className="text-muted-foreground">{gt`Loading the request…`}</p>
      ) : canOperate ? null : (
        <p className="text-muted-foreground">{gt`This connection can only read.`}</p>
      )}
      {value?.approvals.map((request) => (
        <ApprovalAsk key={request.requestId} thread={thread} request={request} enabled={enabled} />
      ))}
      {value?.questions.map((request) => (
        <QuestionAsk
          key={request.requestId}
          thread={thread}
          request={request}
          enabled={enabled}
          hasNext={hasNext}
        />
      ))}
      {value?.forms.map((request) => (
        <ToolFormCard
          key={request.requestId}
          environmentId={environmentId}
          threadId={threadId}
          request={request}
        />
      ))}
      {value?.links.map((request) => (
        <ToolLinkCard
          key={request.requestId}
          environmentId={environmentId}
          threadId={threadId}
          request={request}
        />
      ))}
      {value?.cards.map((item) => (
        <CardAsk key={item.id} thread={thread} item={item} />
      ))}
      {value?.signIns.map((item) =>
        item.mcpSignIn && item.providerThreadId ? (
          <McpSignInCard
            key={item.id}
            environmentId={environmentId}
            threadId={threadId}
            providerThreadId={item.providerThreadId}
            server={item.mcpSignIn.server}
            noticeAt={DateTime.toEpochMillis(item.updatedAt)}
          />
        ) : null,
      )}
      {/* The chat list says it asks, and its records show nothing this app can draw. */}
      {value !== null && live && (value.unknown || (has("request") && !hasRequest(value))) ? (
        <Ask label={gt`Request`}>
          <p>{gt`This app does not know this kind of request. Update Swarm Galaxy, or open the chat to see it.`}</p>
          <Actions>
            <Button size="sm" variant="outline" onClick={onOpenChat}>
              {gt`Open chat`}
            </Button>
          </Actions>
        </Ask>
      ) : null}
      {value?.signInAgain ? (
        <Ask label={gt`Sign in`}>
          <p>{gt`The agent's sign-in ran out. Sign in to it again in the settings, then go on in the chat.`}</p>
          <Actions>
            <Button size="sm" variant="outline" onClick={onOpenChat}>
              {gt`Open chat`}
            </Button>
          </Actions>
        </Ask>
      ) : null}
      {has("action") ? <UserWorkAsk shell={shell} enabled={enabled} /> : null}
      {has("guest") ? (
        <GuestPendingMessages
          threadRef={thread}
          onImageExpand={onOpenChat}
          onFileOpen={onOpenChat}
        />
      ) : null}
      {has("plan") && value !== null && value.plan !== null ? (
        <PlanAsk
          key={value.plan.id}
          shell={shell}
          thread={thread}
          plan={value.plan}
          enabled={enabled}
          onOpenChat={onOpenChat}
        />
      ) : null}
      {has("limit") && shell.latestRun !== null ? (
        <LimitAsk shell={shell} runId={shell.latestRun.runId} onOpenChat={onOpenChat} />
      ) : null}
      {has("held") ? <HeldAsk thread={thread} enabled={enabled} onOpenChat={onOpenChat} /> : null}
      {has("stop") ? <StopAsk thread={thread} /> : null}
      {has("setup")
        ? value?.failedSetups.map((runId) => (
            <SetupAsk key={runId} thread={thread} runId={runId} enabled={enabled} />
          ))
        : null}
    </>
  );
}
