import {
  buildPendingUserInputAnswers,
  draftAnswerProblem,
  type PendingUserInputDraftAnswer,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
} from "@t3tools/client-runtime/state/pending-user-input";
import { secretRequestFailureMessage } from "@t3tools/client-runtime/secret-request";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  appendUnsentAnswers,
  declinePendingApprovals,
  displacedCustomAnswer,
  onThreadRequestsResolved,
  pruneResolvedUserInputDrafts,
  questionAnswerModel,
  sendApprovalFeedback,
  seedUserInputDraftAnswers,
  type ThreadPendingApproval,
  type ThreadPendingUserInput,
  type ThreadUserInputQuestion,
  unsentCustomAnswers,
  userInputDraftKey,
} from "@t3tools/client-runtime/state/thread-requests";
import type { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderApprovalDecision } from "@t3tools/contracts/providerPolicy";
import { secretRequestPageUrl } from "@t3tools/contracts/secretRequest";
import { msg } from "gt-i18n";
import * as Atom from "effect/reactivity/Atom";

import { queueComposerDraft } from "../features/thread/Composer.tsx";
import { m as mNow } from "../i18n/messages.ts";
import { openUrl } from "../platform/native.ts";
import { alert, confirm, promptSecrets } from "../ui/uikit.ts";
import { readComposerDraft, waitForComposerDraftsLoaded } from "./composerDrafts.ts";
import { appAtomRegistry } from "./registry.ts";
import { serverEnvironment } from "./server.ts";
import {
  composerSettingsAtom,
  environmentThreadDetails,
  reconcileAnswerModel,
  threadEnvironment,
} from "./threads.ts";

type ThreadRef = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

/** Edited answers per request; suggested answers show until the user changes them. */
export const userInputDraftsAtom = Atom.make<
  Record<string, Record<string, PendingUserInputDraftAnswer>>
>({}).pipe(Atom.keepAlive);

/** The request a response is in flight for, so its buttons disable until the server answers. */
export const respondingRequestsAtom = Atom.make<Readonly<Record<string, true>>>({}).pipe(
  Atom.keepAlive,
);

// Another device, an interrupt or the turn ending can resolve a request; its drafts go with it.
// Stop, expiry or dismissal sent nothing, so typed answers move to the thread's composer first.
onThreadRequestsResolved(({ environmentId, threadId, pendingRequestIds, unansweredRequestIds }) => {
  const drafts = appAtomRegistry.get(userInputDraftsAtom);
  const unsentAnswers = unsentCustomAnswers(drafts, environmentId, threadId, unansweredRequestIds);
  if (unsentAnswers.length > 0) {
    void waitForComposerDraftsLoaded().then(() => {
      const text = readComposerDraft(`${environmentId}:${threadId}`).text;
      queueComposerDraft(
        { environmentId, threadId },
        appendUnsentAnswers(text, unsentAnswers),
        "append",
      );
    });
  }
  const pruned = pruneResolvedUserInputDrafts(drafts, environmentId, threadId, pendingRequestIds);
  if (pruned !== drafts) appAtomRegistry.set(userInputDraftsAtom, pruned);
});

/** The question drafts the card shows: edits over the provider's suggested answers. */
export function userInputDrafts(
  drafts: Record<string, Record<string, PendingUserInputDraftAnswer>>,
  ref: ThreadRef,
  request: ThreadPendingUserInput,
): Record<string, PendingUserInputDraftAnswer> {
  return seedUserInputDraftAnswers(
    request.questions,
    drafts[userInputDraftKey(ref.environmentId, ref.threadId, request.requestId)] ?? {},
  );
}

function updateDraft(
  ref: ThreadRef,
  request: ThreadPendingUserInput,
  question: ThreadUserInputQuestion,
  change: (draft: PendingUserInputDraftAnswer | undefined) => PendingUserInputDraftAnswer,
) {
  const all = appAtomRegistry.get(userInputDraftsAtom);
  const key = userInputDraftKey(ref.environmentId, ref.threadId, request.requestId);
  const seeded = userInputDrafts(all, ref, request)[question.id];
  appAtomRegistry.set(userInputDraftsAtom, {
    ...all,
    [key]: { ...all[key], [question.id]: change(seeded) },
  });
}

export function selectUserInputOption(
  ref: ThreadRef,
  request: ThreadPendingUserInput,
  question: ThreadUserInputQuestion,
  value: string,
) {
  let displaced = "";
  updateDraft(ref, request, question, (draft) => {
    const next = togglePendingUserInputOptionSelection(question, draft, value);
    displaced = displacedCustomAnswer(draft, next);
    return next;
  });
  // The typed text is the user's own words: keep it in the thread's composer, not nowhere.
  if (displaced) {
    void waitForComposerDraftsLoaded().then(() => {
      const text = readComposerDraft(`${ref.environmentId}:${ref.threadId}`).text;
      queueComposerDraft(ref, appendUnsentAnswers(text, [displaced]), "append");
    });
  }
}

export function setUserInputCustomAnswer(
  ref: ThreadRef,
  request: ThreadPendingUserInput,
  question: ThreadUserInputQuestion,
  text: string,
) {
  updateDraft(ref, request, question, (draft) =>
    setPendingUserInputCustomAnswer(question, draft, text),
  );
}

async function whileResponding<A>(requestId: RuntimeRequestId, run: () => Promise<A>) {
  const current = appAtomRegistry.get(respondingRequestsAtom);
  if (current[requestId]) return undefined;
  appAtomRegistry.set(respondingRequestsAtom, { ...current, [requestId]: true });
  try {
    return await run();
  } finally {
    const { [requestId]: _done, ...rest } = appAtomRegistry.get(respondingRequestsAtom);
    appAtomRegistry.set(respondingRequestsAtom, rest);
  }
}

export function respondToApproval(
  ref: ThreadRef,
  requestId: RuntimeRequestId,
  decision: ProviderApprovalDecision,
  feedback?: string,
) {
  const approval = appAtomRegistry
    .get(environmentThreadDetails.pendingRequestsAtom(ref))
    ?.approvals.find((entry) => entry.requestId === requestId);
  if (approval?.responseCapability !== "live") return Promise.resolve(undefined);
  const page = approval.link === undefined ? null : secretRequestPageUrl(approval.link.url);
  return whileResponding(requestId, async () => {
    const result = await runAtomCommand(appAtomRegistry, threadEnvironment.respondToApproval, {
      environmentId: ref.environmentId,
      input: {
        threadId: ref.threadId,
        requestId,
        decision,
        ...(feedback === undefined ? {} : { feedback }),
      },
    });
    if (result._tag === "Success" && decision === "accept" && page !== null) openUrl(page.href);
    return result;
  });
}

/**
 * apps/mobile's send while approvals wait: the text is the first approval's decline feedback
 * when it takes feedback (resolves "responded"), else every approval is declined first and the
 * message steers the agent (resolves whether it may send).
 */
export async function declineForSend(
  ref: ThreadRef,
  approvals: ReadonlyArray<ThreadPendingApproval>,
  text: string,
): Promise<"responded" | boolean> {
  const respond = (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
    feedback?: string,
  ) => respondToApproval(ref, requestId, decision, feedback);
  const first = approvals[0];
  if (first?.supportsFeedback) {
    return (await sendApprovalFeedback(first, text, respond)) ? "responded" : false;
  }
  return declinePendingApprovals(approvals, respond);
}

/** Questions whose answer is typed into a native secure alert, never into a field of the card. */
function privateQuestions(
  request: ThreadPendingUserInput,
  drafts: Record<string, PendingUserInputDraftAnswer>,
) {
  return request.questions.filter(
    (question) =>
      question.secret === true &&
      question.allowCustomAnswer !== false &&
      !drafts[question.id]?.selectedOptionValues?.length,
  );
}

/** What the card itself holds, or null while a question it shows is unanswered. */
export function cardAnswers(
  request: ThreadPendingUserInput,
  drafts: Record<string, PendingUserInputDraftAnswer>,
) {
  const hidden = new Set(privateQuestions(request, drafts).map((question) => question.id));
  return buildPendingUserInputAnswers(
    request.questions.filter((question) => !hidden.has(question.id)),
    drafts,
  );
}

/** The typed secrets go straight to the server's private channel and are dropped. */
async function submitPrivateAnswers(
  ref: ThreadRef,
  request: ThreadPendingUserInput,
  answers: Record<string, string | ReadonlyArray<string>>,
) {
  const { form } = request;
  if (form === undefined) return undefined;
  const asked = privateQuestions(
    request,
    userInputDrafts(appAtomRegistry.get(userInputDraftsAtom), ref, request),
  );
  const title = form.tool?.server ?? mNow(msg("Private question from the agent"));
  const typed =
    asked.length === 0
      ? []
      : await promptSecrets({
          title,
          message: mNow(msg("Hidden answers are not kept in the chat.")),
          fields: asked.map((question) => ({
            label: question.header,
            placeholder: question.header,
            secure: true,
          })),
          confirmText: mNow(msg("Send")),
        });
  if (typed === undefined) return undefined;
  const values = asked.map((question, index) => [question.id, typed[index]?.trim() ?? ""] as const);
  const problem = asked
    .map((question, index) => {
      const customAnswer = values[index]?.[1] ?? "";
      if (customAnswer !== "") return draftAnswerProblem(question, { customAnswer }, mNow);
      return question.required === false ? null : mNow(msg("Fill this in to send the form."));
    })
    .find((message) => message !== null);
  if (problem !== undefined) {
    alert(title, problem);
    return undefined;
  }
  const send = () =>
    runAtomCommand(
      appAtomRegistry,
      serverEnvironment.answerSecretRequest,
      {
        environmentId: ref.environmentId,
        input: {
          threadId: ref.threadId,
          turnItemId: form.turnItemId,
          answer: { type: "question", answers: { ...answers, ...Object.fromEntries(values) } },
        },
      },
      // The failure cause holds the typed secret; keep it out of the console.
      { reportFailure: false, reportDefect: false },
    );
  let result = await send();
  // The native alert is gone with its fields, so the typed text waits here for another try.
  while (
    result._tag === "Failure" &&
    !isAtomCommandInterrupted(result) &&
    (await confirm({
      title,
      message: secretRequestFailureMessage(squashAtomCommandFailure(result), mNow),
      confirmText: mNow(msg("Try again")),
    }))
  ) {
    result = await send();
  }
  return result;
}

export function submitUserInput(ref: ThreadRef, request: ThreadPendingUserInput) {
  const answers = cardAnswers(
    request,
    userInputDrafts(appAtomRegistry.get(userInputDraftsAtom), ref, request),
  );
  if (answers === null || request.responseCapability === "not_resumable") {
    return Promise.resolve(undefined);
  }
  if (request.form?.secret === true) {
    return whileResponding(request.requestId, () => submitPrivateAnswers(ref, request, answers));
  }
  const thread = appAtomRegistry.get(environmentThreadDetails.threadAtom(ref));
  const pick = appAtomRegistry.get(composerSettingsAtom(ref)).modelSelection;
  const selection = questionAnswerModel(request, thread?.projection.thread.modelSelection, pick);
  return whileResponding(request.requestId, async () => {
    const result = await runAtomCommand(appAtomRegistry, threadEnvironment.respondToUserInput, {
      environmentId: ref.environmentId,
      input: {
        threadId: ref.threadId,
        requestId: request.requestId,
        answers,
        ...selection,
      },
    });
    if (result._tag === "Success" && selection.modelSelection) {
      reconcileAnswerModel(ref, selection.modelSelection, result.value.sequence);
    }
    return result;
  });
}

export function dismissUserInput(ref: ThreadRef, request: ThreadPendingUserInput) {
  const input = { threadId: ref.threadId, requestId: request.requestId };
  // A form waits for a yes or a no, so turning it down is an answer.
  return whileResponding(request.requestId, () =>
    request.dismissible
      ? runAtomCommand(appAtomRegistry, threadEnvironment.dismissUserInput, {
          environmentId: ref.environmentId,
          input,
        })
      : runAtomCommand(appAtomRegistry, threadEnvironment.respondToApproval, {
          environmentId: ref.environmentId,
          input: { ...input, decision: "decline" },
        }),
  );
}
