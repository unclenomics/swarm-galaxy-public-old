import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import type { EnvironmentThreadShell, ThreadStructure } from "@t3tools/client-runtime/state/models";
import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  derivePendingThreadRequests,
  fullAccessOverrideExplanation,
  seedUserInputDraftAnswers,
  type ChildThreadApproval,
  type ThreadPendingApproval,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2RuntimeRequest,
} from "@t3tools/contracts/orchestrationV2";
import { useGT, useMessages } from "gt-react";
import { CircleHelpIcon, ShieldCheckIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { useThreadError, useThreadStatus, useThreadStructureValue } from "../../state/entities";
import { useEnvironmentConnected } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { childThreadApprovalsAtom, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { ApprovalText } from "../chat/ApprovalText";
import { ComposerPendingApprovalActions } from "../chat/ComposerPendingApprovalActions";
import { FeedbackRequestCard } from "../chat/FeedbackRequestCard";
import { HandoffRequestCard } from "../chat/HandoffRequestCard";
import { GalaxyLinkPrompt } from "./GalaxyPairing";
import { PushHooksApprovalDetails } from "../chat/PushHooksApprovalDetails";
import * as DateTime from "effect/DateTime";
import { McpSignInCard } from "../chat/McpSignInCard";
import { GalaxyPrivateForm } from "./GalaxyPrivateForm";
import {
  actionableRequests,
  isApproval,
  needsRecovery,
  validPrivateFields,
} from "./galaxyRequestPolicy";
import { Button } from "../ui/button";

type Item = OrchestrationV2ProjectedTurnItem["item"];
type Card = Extract<
  Item,
  { type: "secret_request" | "feedback_request" | "handoff_request" | "link_request" }
>;
type Receipt = Pick<OrchestrationV2RuntimeRequest, "status" | "decision">;

function cardStatus(item: Card) {
  switch (item.type) {
    case "secret_request":
      return item.secretStatus;
    case "feedback_request":
      return item.feedbackStatus;
    case "handoff_request":
      return item.handoffStatus;
    case "link_request":
      return item.linkStatus;
  }
}

// A shell flag signals that someone is waiting. Only the owning thread's detail
// supplies the request id, response capability and choices that can be acted on.
export function selectGalaxyRequests(structure: ThreadStructure | null) {
  if (!structure) return null;
  const scoped = actionableRequests(structure);
  const pending = derivePendingThreadRequests(scoped);
  const receipts: Record<string, Receipt> = Object.create(null);
  let incomplete = scoped.incomplete;
  for (const request of structure.runtimeRequests) {
    receipts[request.id] = { status: request.status, decision: request.decision };
  }
  const cards: Card[] = [];
  for (const { item } of scoped.local) {
    if (needsRecovery(item) && (item.status === "waiting" || item.status === "pending"))
      incomplete = true;
    if (
      item.type === "secret_request" ||
      item.type === "feedback_request" ||
      item.type === "handoff_request" ||
      item.type === "link_request"
    ) {
      if (cardStatus(item) !== "pending") continue;
      if (
        item.status !== "waiting" ||
        (item.type === "secret_request" && !validPrivateFields(item))
      ) {
        incomplete = true;
        continue;
      }
      cards.push(item);
    }
  }
  return { ...pending, receipts, cards, incomplete, owner: structure.thread.id };
}

export function useGalaxyRequests(ref: ScopedThreadRef | null) {
  return useThreadStructureValue(ref, selectGalaxyRequests);
}

export function FullChatLink({ thread }: { thread: ScopedThreadRef }) {
  const gt = useGT();
  return (
    <Link
      to="/$environmentId/$threadId"
      params={buildThreadRouteParams(thread)}
      className="font-medium text-(--accent-65) underline underline-offset-2"
    >
      {gt`Open full chat`}
    </Link>
  );
}

export function GalaxyRequestNotice({
  thread,
  row,
}: {
  thread: ScopedThreadRef;
  row: OrchestrationV2ProjectedTurnItem;
}) {
  const gt = useGT();
  const { item } = row;
  const online = useEnvironmentConnected(thread.environmentId);
  const live = useThreadStatus(thread) === "live";
  const error = useThreadError(thread);
  if (item.type !== "system_notice") return null;
  if (
    !online ||
    !live ||
    error ||
    item.unsupportedRequest ||
    !item.mcpSignIn ||
    !item.providerThreadId ||
    row.visibility !== "local" ||
    row.sourceThreadId !== thread.threadId ||
    item.threadId !== thread.threadId
  ) {
    return (
      <p className="text-xs wrap-anywhere">
        {item.unsupportedRequest
          ? gt`This request needs a newer app. Update it or ask the worker to resend.`
          : gt`Sign in from the original connected chat.`}{" "}
        <FullChatLink thread={{ ...thread, threadId: row.sourceThreadId }} />
      </p>
    );
  }
  return (
    <McpSignInCard
      environmentId={thread.environmentId}
      threadId={item.threadId}
      providerThreadId={item.providerThreadId}
      server={item.mcpSignIn.server}
      noticeAt={DateTime.toEpochMillis(item.updatedAt)}
    />
  );
}

export function RequestHistory({
  thread,
  row,
  receipts,
}: {
  thread: ScopedThreadRef;
  row: OrchestrationV2ProjectedTurnItem;
  receipts: Readonly<Record<string, Receipt>> | undefined;
}) {
  const gt = useGT();
  const { item } = row;
  const owner =
    row.visibility === "local" &&
    row.sourceThreadId === thread.threadId &&
    item.threadId === thread.threadId;
  let text;
  switch (item.type) {
    case "approval_request":
    case "user_input_request": {
      const record =
        owner && receipts && Object.hasOwn(receipts, item.requestId)
          ? receipts[item.requestId]
          : undefined;
      if (record?.status === "pending") return null;
      if (!owner) text = gt`Request from another chat. Reply in the original conversation.`;
      else if (record?.status === "expired")
        text = gt`Request expired. Ask the worker to send a new one.`;
      else if (record?.status === "cancelled" || record?.decision === "cancel")
        text = gt`Request cancelled`;
      else if (record?.decision === "decline") text = gt`Declined`;
      else if (record?.decision) text = gt`Approved`;
      else if (
        record?.status === "resolved" ||
        (item.type === "user_input_request" && item.questionAnswer)
      )
        text = gt`Request answered`;
      else text = gt`Request details unavailable. Check the full chat before replying.`;
      break;
    }
    case "secret_request":
    case "feedback_request":
    case "handoff_request":
    case "link_request":
      if (owner && cardStatus(item) === "pending") return null;
      if (!owner) text = gt`Request from another chat. Reply in the original conversation.`;
      else if (item.type === "secret_request")
        text =
          item.secretStatus === "cancelled"
            ? gt`Private request closed. Ask for a new one if it expired.`
            : gt`Private input · ${{ status: item.secretStatus }}`;
      else if (item.type === "feedback_request")
        text = gt`Feedback · ${{ status: item.feedbackStatus }}`;
      else if (item.type === "handoff_request")
        text = gt`Move chat · ${{ status: item.handoffStatus }}`;
      else text = gt`Link device · ${{ status: item.linkStatus }}`;
      break;
    default:
      if (!needsRecovery(item)) return null;
      text = gt`This request needs the full chat.`;
  }
  return (
    <div className="text-xs text-(--ink-secondary) wrap-anywhere">
      {text} <FullChatLink thread={{ ...thread, threadId: row.sourceThreadId }} />
    </div>
  );
}

const quiet = { reportFailure: false, reportDefect: false };

// The server owns resolution. A successful reply stays locked until the new
// projection arrives, including the window between an RPC reply and its event.
function useReply(enabled: boolean) {
  const lock = useRef(false);
  const [phase, setPhase] = useState<"ready" | "sending" | "sent" | "failed">("ready");
  const submit = async (command: () => Promise<{ readonly _tag: string }>) => {
    if (!enabled || lock.current) return;
    lock.current = true;
    setPhase("sending");
    try {
      if ((await command())._tag === "Success") {
        setPhase("sent");
        return;
      }
    } catch {
      // A transport error can contain request data. Never echo it into chat or logs.
    }
    lock.current = false;
    setPhase("failed");
  };
  const gt = useGT();
  const notice =
    phase === "failed" ? (
      <p
        role="alert"
        className="text-(--alarm-65)"
      >{gt`Reply unconfirmed. Check the request, then choose again to retry.`}</p>
    ) : phase !== "ready" ? (
      <p role="status">
        {phase === "sending" ? gt`Sending…` : gt`Sent. Waiting for confirmation…`}
      </p>
    ) : null;
  return { submit, busy: phase === "sending" || phase === "sent", notice };
}

function Approval({
  thread,
  request,
  enabled,
}: {
  thread: ScopedThreadRef;
  request: ThreadPendingApproval;
  enabled: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const respond = useOrchestrationCommand(threadEnvironment.respondToApproval, quiet);
  const supported =
    isApproval(request.requestKind) &&
    request.responseCapability === "live" &&
    request.options?.length !== 0 &&
    Boolean(request.detail?.trim() || request.pushHooks || (request.appName && request.reason));
  const [feedback, setFeedback] = useState("");
  const { submit, busy, notice } = useReply(enabled && supported);
  return (
    <section className="grid min-w-0 gap-2" aria-label={gt`Approval needed`}>
      <h3 className="flex items-center gap-1.5 font-semibold text-(--accent-65)">
        <ShieldCheckIcon aria-hidden className="size-4 shrink-0" />
        {gt`Approval needed`} {request.appName}
      </h3>
      {request.pushHooks ? (
        <PushHooksApprovalDetails pushHooks={request.pushHooks} />
      ) : request.detail ? (
        <ApprovalText text={request.detail} label={gt`Requested action`} />
      ) : null}
      {request.reason ? <p dir="auto">{request.reason}</p> : null}
      {request.fullAccessOverride ? (
        <p>{fullAccessOverrideExplanation(request.fullAccessOverride, m)}</p>
      ) : null}
      {request.options?.map((o) =>
        o.warning ? (
          <p key={o.decision} className="text-(--accent-75)">
            {o.label} · {o.warning}
          </p>
        ) : null,
      )}
      {supported ? (
        <>
          <p className="text-(--ink-secondary)">{gt`Approve lets the worker proceed. Decline blocks this action.`}</p>
          {request.supportsFeedback ? (
            <textarea
              aria-label={gt`Feedback if you decline`}
              rows={1}
              disabled={!enabled || busy}
              value={feedback}
              onChange={(event) => setFeedback(event.currentTarget.value)}
              className="w-full rounded-xs border border-(--line-strong) bg-(--bg-well) px-2 py-1.5"
              placeholder={gt`Optional feedback if you decline`}
            />
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-1.5">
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
          </div>
        </>
      ) : (
        <p>{gt`This action can’t be approved here. Check the full chat or ask the worker to send it again.`}</p>
      )}
      {notice}
    </section>
  );
}

function Questions({
  thread,
  request,
  enabled,
}: {
  thread: ScopedThreadRef;
  request: ThreadPendingUserInput;
  enabled: boolean;
}) {
  const gt = useGT();
  const id = useId();
  const respond = useOrchestrationCommand(threadEnvironment.respondToUserInput, quiet);
  const dismiss = useOrchestrationCommand(threadEnvironment.dismissUserInput, quiet);
  const { questions, requestId } = request;
  const supported =
    (request.responseCapability === "live" || request.responseCapability === "message") &&
    questions.length > 0 &&
    questions.every((q) => q.options.length > 0 || q.allowCustomAnswer !== false);
  const { submit, busy, notice } = useReply(enabled && supported);
  const [drafts, setDrafts] = useState<Record<string, PendingUserInputDraftAnswer>>({});
  const answers = seedUserInputDraftAnswers(questions, drafts);
  const result = buildPendingUserInputAnswers(questions, answers);
  const scope = { threadId: thread.threadId, requestId };
  const disabled = !enabled || busy || !supported;
  return (
    <section aria-label={gt`Worker questions`} className="grid min-w-0 gap-2">
      {questions.map((q, i) => {
        const draft = Object.hasOwn(answers, q.id) ? answers[q.id] : undefined;
        const update = (value: PendingUserInputDraftAnswer) =>
          setDrafts({ ...drafts, [q.id]: value });
        return (
          <fieldset key={q.id} className="grid min-w-0 gap-1.5" disabled={disabled}>
            <legend className="mb-1.5 w-full">
              <span className="mb-1 flex items-center gap-1.5 font-semibold text-(--accent-65)">
                <CircleHelpIcon aria-hidden className="size-4 shrink-0" />
                {q.header} {q.required === false ? gt`(optional)` : null}
              </span>
              <span className="font-medium" dir="auto">
                {q.question}
              </span>
            </legend>
            {q.multiSelect ? (
              <p className="text-(--ink-secondary)">
                {q.minSelections
                  ? gt`Choose at least ${{ count: q.minSelections }}.`
                  : gt`Choose all that apply.`}
              </p>
            ) : null}
            {q.options.map((option) => {
              const value = option.value ?? option.label;
              const checked = isPendingUserInputOptionSelected(q, draft, value);
              return (
                <label
                  key={value}
                  className="flex min-w-0 cursor-pointer items-start gap-2 rounded-xs border border-(--line-strong) bg-(--bg-well) p-2 has-checked:border-(--accent-60) has-checked:bg-(--accent-15) focus-within:ring-1 focus-within:ring-inset focus-within:ring-(--accent-65)"
                >
                  <input
                    className="mt-0.5 shrink-0 accent-(--accent-65)"
                    name={id + i}
                    type={q.multiSelect ? "checkbox" : "radio"}
                    checked={checked}
                    onChange={() => update(togglePendingUserInputOptionSelection(q, draft, value))}
                  />
                  <span className="grid min-w-0 gap-0.5">
                    <span className="font-medium" dir="auto">
                      {option.label}
                    </span>
                    {option.description !== option.label ? (
                      <span className="text-(--ink-secondary)" dir="auto">
                        {option.description}
                      </span>
                    ) : null}
                    {option.preview ? (
                      <span className="whitespace-pre-wrap" dir="auto">
                        {option.preview}
                      </span>
                    ) : null}
                  </span>
                </label>
              );
            })}
            {q.allowCustomAnswer !== false ? (
              <textarea
                rows={1}
                aria-label={q.question}
                placeholder={gt`Type an answer…`}
                autoComplete="off"
                value={draft?.customAnswer ?? ""}
                className="w-full resize-y rounded-xs border border-(--line-strong) bg-(--bg-well) px-2 py-1.5 focus:border-(--accent-65)"
                onChange={(event) =>
                  update(setPendingUserInputCustomAnswer(q, draft, event.currentTarget.value))
                }
              />
            ) : null}
          </fieldset>
        );
      })}
      {!supported ? (
        <p>{gt`This question can’t accept a reply here. Ask the worker to send it again.`}</p>
      ) : (
        <div className="flex flex-wrap items-center justify-end gap-2">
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
          <Button
            size="sm"
            disabled={disabled || result === null}
            onClick={() =>
              result &&
              void submit(() =>
                respond({
                  environmentId: thread.environmentId,
                  input: { ...scope, answers: result },
                }),
              )
            }
          >{gt`Send answer`}</Button>
        </div>
      )}
      {notice}
    </section>
  );
}

function RelatedApproval({ entry }: { entry: ChildThreadApproval }) {
  const gt = useGT();
  const connected = useEnvironmentConnected(entry.thread.environmentId);
  const live = useThreadStatus(entry.thread) === "live";
  const canOperate = useEnvironmentScope(entry.thread.environmentId, AuthOrchestrationOperateScope);
  return (
    <div className="grid min-w-0 gap-1.5">
      <p>
        {gt`From ${{ title: entry.title }}`} · <FullChatLink thread={entry.thread} />
      </p>
      {!connected || !live ? (
        <p>{gt`Waiting for the original chat to reconnect.`}</p>
      ) : !canOperate ? (
        <p>{gt`This connection is read-only.`}</p>
      ) : null}
      <Approval
        request={entry.approval}
        thread={entry.thread}
        enabled={connected && live && canOperate}
      />
    </div>
  );
}

function NativeRequest({ thread, item }: { thread: ScopedThreadRef; item: Card }) {
  const gt = useGT();
  const { environmentId } = thread;
  const canAnswerSecret = useAtomValue(
    serverEnvironment.answerSecretRequest.permissionAtom(environmentId),
  );
  if (item.threadId !== thread.threadId) return null;
  switch (item.type) {
    case "secret_request":
      return canAnswerSecret ? (
        <GalaxyPrivateForm environmentId={environmentId} item={item} />
      ) : (
        <p>{gt`Private input required. Use a connection with permission to answer. Keep it out of chat.`}</p>
      );
    case "feedback_request":
      return <FeedbackRequestCard environmentId={environmentId} item={item} visibility="local" />;
    case "link_request":
      return <GalaxyLinkPrompt sourceId={environmentId} request={item} />;
    case "handoff_request":
      return <HandoffRequestCard environmentId={environmentId} item={item} visibility="local" />;
  }
}

export function GalaxyRequests({
  thread,
  shell,
  requests,
}: {
  thread: ScopedThreadRef;
  shell: EnvironmentThreadShell;
  requests: ReturnType<typeof selectGalaxyRequests>;
}) {
  const gt = useGT();
  const { environmentId } = thread;
  const connected = useEnvironmentConnected(environmentId);
  const status = useThreadStatus(thread);
  const syncError = useThreadError(thread);
  const mismatched = requests !== null && requests.owner !== thread.threadId;
  if (mismatched) requests = null;
  const live = connected && status === "live" && !syncError && !mismatched;
  const retry = useAtomCommand(environmentCatalog.retryNow, quiet);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const children = useAtomValue(childThreadApprovalsAtom(thread));
  const count =
    children.length +
    (requests ? requests.approvals.length + requests.userInputs.length + requests.cards.length : 0);
  const waiting =
    shell.hasPendingApprovals ||
    shell.hasPendingUserInput ||
    shell.source.status === "waiting" ||
    shell.source.pendingRuntimeRequest != null;
  if (!count && !waiting && !requests?.incomplete && !syncError && !mismatched) return null;
  return (
    <aside
      aria-label={gt`Requests`}
      data-galaxy-requests=""
      tabIndex={0}
      className="max-h-[65%] min-h-0 scroll-pt-12 scrollbar-gutter-both overflow-y-auto overscroll-contain border-t border-(--accent-55) bg-(--bg-deck) text-xs leading-normal text-(--ink-primary) wrap-anywhere"
    >
      <div className="sticky top-0 z-10 mx-auto flex w-full max-w-4xl flex-wrap items-center justify-between gap-1 border-b border-(--line-default) bg-(--bg-surface) px-2.5 py-1.5">
        <strong role="status" className="font-semibold text-(--accent-75)">
          {count ? gt`Needs your reply (${{ count }})` : gt`Waiting for input`}
        </strong>
        <FullChatLink thread={thread} />
      </div>
      <div className="mx-auto grid w-full max-w-4xl min-w-0 gap-2 px-2.5 py-2 [&>section+section]:border-t [&>section+section]:border-(--line-strong) [&>section+section]:pt-2">
        {!connected || syncError ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2">
            {syncError
              ? gt`This chat could not load. Reconnect or open full chat in the latest app.`
              : gt`Disconnected. Nothing will be sent automatically.`}
            <Button
              variant="outline"
              size="sm"
              onClick={() => void retry(environmentId)}
            >{gt`Reconnect`}</Button>
          </div>
        ) : !live ? (
          <p role="status">{gt`Checking the latest request…`}</p>
        ) : !canOperate && (requests?.approvals.length || requests?.userInputs.length) ? (
          <p>{gt`This connection is read-only. Use a connection with permission to reply.`}</p>
        ) : null}
        {live && (!count || requests?.incomplete) ? (
          <p role="alert">{gt`This request is missing details or needs a newer app. Open full chat, update the app or ask the worker to resend it.`}</p>
        ) : null}
        {requests?.approvals.map((request) => (
          <Approval
            key={JSON.stringify([request.requestId, request.createdAt])}
            thread={thread}
            request={request}
            enabled={live && canOperate}
          />
        ))}
        {requests?.userInputs.map((request) => (
          <Questions
            key={JSON.stringify([request.requestId, request.createdAt])}
            thread={thread}
            request={request}
            enabled={live && canOperate}
          />
        ))}
        {live ? (
          requests?.cards.map((item) => (
            <NativeRequest
              key={JSON.stringify([
                item.type,
                item.id,
                item.type === "secret_request"
                  ? [item.fields, item.delivery, item.url, item.label, item.reason]
                  : null,
              ])}
              thread={thread}
              item={item}
            />
          ))
        ) : requests?.cards.some((item) => item.type === "secret_request") ? (
          <p>{gt`Private input required. Wait for the secure field and keep the value out of chat.`}</p>
        ) : null}
        {live &&
          children.map((entry) => (
            <RelatedApproval
              key={JSON.stringify([
                entry.thread.environmentId,
                entry.thread.threadId,
                entry.approval.requestId,
              ])}
              entry={entry}
            />
          ))}
      </div>
    </aside>
  );
}
