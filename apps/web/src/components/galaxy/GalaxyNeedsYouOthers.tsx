import { useAtomValue } from "@effect/atom-react";
import { readWorkflowQuestion } from "@t3tools/client-runtime/workflows";
import { useGT, useMessages } from "gt-react";
import { type ReactNode, useId, useState } from "react";

import { reviewHostRequest } from "../../cloud/managedRelayState";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { authEnvironment } from "../../state/auth";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import ChatMarkdown from "../ChatMarkdown";
import { useApprovalArmed } from "../auth/ConnectAgentSurface";
import { AgentSignInCard } from "../chat/ToolRequestCard";
import { describeConnectDeviceClient } from "../settings/ConnectionsSettings.logic";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { answerWorkerQuestion } from "./galaxyNeedsYouBoard";
import { useReply } from "./GalaxyRequests";
import { ProviderSignInAsk } from "./GalaxySignIn";
import { type NeedsYouOther, needsYouOthersAtom } from "./needsYouState";

type Other<T extends NeedsYouOther["type"]> = Extract<NeedsYouOther, { readonly type: T }>;

const QUIET = { reportFailure: false, reportDefect: false } as const;
const SUCCESS = { _tag: "Success" } as const;
const FAILURE = { _tag: "Failure" } as const;

const Row = ({ children }: { readonly children: ReactNode }) => (
  <div className="flex flex-wrap items-center gap-1.5">{children}</div>
);

function WorkerAsk({
  entry: { question },
  hasNext,
}: {
  readonly entry: Other<"worker-question">;
  readonly hasNext: boolean;
}) {
  const gt = useGT();
  const [typed, setTyped] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);
  const { submit, busy, notice } = useReply(true);
  const words = typed.trim();
  const send = (choice: string) => {
    setSaveError(null);
    void submit(async () => {
      const result = await answerWorkerQuestion(question, {
        answer: choice || words,
        // Next to a choice, or for something to check, what was typed says more about it.
        note: choice || question.verify ? words : "",
      });
      if (result.ok) return SUCCESS;
      setSaveError(result.error);
      return FAILURE;
    });
  };
  const answerLabel = hasNext ? gt`Answer and go to next` : gt`Send answer`;
  return (
    <>
      <p dir="auto" className="whitespace-pre-line">
        {question.ask}
      </p>
      {question.steps.length > 0 ? (
        <ol className="grid list-decimal gap-0.5 ps-5 text-muted-foreground">
          {question.steps.map((step) => (
            <li key={step} dir="auto">
              {step}
            </li>
          ))}
        </ol>
      ) : null}
      {question.recommendation ? (
        <p dir="auto" className="text-muted-foreground">
          {gt`The worker suggests: ${{ suggestion: question.recommendation }}`}
        </p>
      ) : null}
      {question.options.map((option, index) => (
        <div key={option.label} className="grid justify-items-start gap-0.5">
          <Button
            size="sm-multiline"
            variant={index === 0 ? "default" : "outline"}
            disabled={busy}
            onClick={() => send(option.label)}
          >
            <span dir="auto">{option.label}</span>
          </Button>
          {option.consequence ? (
            <span dir="auto" className="text-muted-foreground">
              {option.consequence}
            </span>
          ) : null}
        </div>
      ))}
      <Textarea
        size="sm"
        rows={1}
        aria-label={question.verify ?? gt`Your own words`}
        placeholder={
          question.verify ??
          (question.options.length > 0 ? gt`Or in your own words` : gt`Your answer`)
        }
        autoComplete="off"
        disabled={busy}
        value={typed}
        onChange={(event) => setTyped(event.currentTarget.value)}
      />
      {words !== "" ? (
        <>
          <p className="text-muted-foreground">
            {gt`The worker reads this as plain text. Do not type a password or a key here.`}
          </p>
          <Row>
            <Button
              size="sm"
              variant={question.options.length > 0 ? "outline" : "default"}
              disabled={busy}
              onClick={() => send("")}
            >
              {answerLabel}
            </Button>
          </Row>
        </>
      ) : null}
      {saveError ? (
        <p role="alert" className="text-destructive-foreground" dir="auto">
          {saveError}
        </p>
      ) : (
        notice
      )}
    </>
  );
}

function WorkflowAsk({
  entry: { key, environmentId, question },
}: {
  readonly entry: Other<"workflow-question">;
}) {
  const gt = useGT();
  const reasonId = useId();
  const view = readWorkflowQuestion(question);
  const canAnswer = useAtomValue(
    serverEnvironment.answerWorkflowQuestion.permissionAtom(environmentId),
  );
  const answer = useAtomCommand(serverEnvironment.answerWorkflowQuestion, QUIET);
  const [reason, setReason] = useState("");
  const { submit, busy, notice } = useReply(canAnswer);
  const words = reason.trim();
  const needsReason = view.choices.some((choice) => choice.requireReason);
  return (
    <>
      <p dir="auto">{view.title}</p>
      {view.body ? (
        <div className="max-h-60 overflow-auto rounded-xs bg-(--bg-well) p-2">
          <ChatMarkdown text={view.body} cwd={undefined} isStreaming={false} />
        </div>
      ) : null}
      {view.links.map((link) => (
        <a
          key={link.url}
          href={link.url}
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-2"
          dir="auto"
        >
          {link.label}
        </a>
      ))}
      <Textarea
        size="sm"
        rows={1}
        aria-label={gt`Reason`}
        aria-describedby={needsReason ? reasonId : undefined}
        placeholder={gt`Reason`}
        disabled={!canAnswer || busy}
        value={reason}
        onChange={(event) => setReason(event.currentTarget.value)}
      />
      {needsReason && words === "" ? (
        <p id={reasonId} className="text-muted-foreground">
          {gt`Some choices need a reason first.`}
        </p>
      ) : null}
      <Row>
        {view.choices.map((choice, index) => (
          <Button
            key={choice.value}
            size="sm-multiline"
            variant={index === 0 ? "default" : "outline"}
            aria-description={choice.description ?? undefined}
            disabled={!canAnswer || busy || (choice.requireReason && words === "")}
            onClick={() =>
              void submit(async () => {
                // The server knows a question by its run and name alone, so an answer to one that
                // was asked again would go to the newer one.
                const open = appAtomRegistry.get(needsYouOthersAtom);
                if (!open.some((other) => other.key === key)) return FAILURE;
                return answer({
                  environmentId,
                  input: {
                    runId: question.runId,
                    name: question.name,
                    choice: choice.value,
                    ...(words === "" ? {} : { reason: words }),
                  },
                });
              })
            }
          >
            <span dir="auto">{choice.value}</span>
          </Button>
        ))}
      </Row>
      {canAnswer ? null : (
        <p className="text-muted-foreground">{gt`This connection can only read.`}</p>
      )}
      {notice}
    </>
  );
}

function DeviceAsk({ entry }: { readonly entry: Other<"device"> }) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, id, request } = entry;
  const approve = useAtomCommand(authEnvironment.approveConnectDevice, QUIET);
  const deny = useAtomCommand(authEnvironment.revokePairingLink, QUIET);
  const armed = useApprovalArmed(true);
  const { submit, busy, notice } = useReply(true);
  return (
    <>
      <p>{gt`A new device wants to connect to ${{ computer: entry.environmentLabel }}.`}</p>
      <p className="font-mono text-base tabular-nums" dir="ltr">
        {request.verificationCode}
      </p>
      <p className="text-muted-foreground" dir="auto">
        {describeConnectDeviceClient(request, m)}
      </p>
      <p>{gt`Approve only if the device in front of you shows this code.`}</p>
      <Row>
        <Button
          size="sm"
          disabled={busy || !armed}
          onClick={() =>
            void submit(async () => {
              const result = await approve({ environmentId, input: { pairingLinkId: id } });
              return result._tag === "Success" && !result.value.approved ? FAILURE : result;
            })
          }
        >
          {gt`Approve`}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void submit(() => deny({ environmentId, input: { id } }))}
        >
          {gt`Deny`}
        </Button>
      </Row>
      {notice}
    </>
  );
}

/** Asked in a window of its own over the whole app, so here it only says what it is. */
function InItsWindow({ children }: { readonly children: string }) {
  const gt = useGT();
  return (
    <>
      <p dir="auto">{children}</p>
      <p className="text-muted-foreground">{gt`Answer it in the window that is open.`}</p>
    </>
  );
}

/** What waits for the user outside any chat. */
export function OtherRequest({
  entry,
  hasNext,
}: {
  readonly entry: NeedsYouOther;
  readonly hasNext: boolean;
}) {
  const gt = useGT();
  switch (entry.type) {
    case "worker-question":
      return <WorkerAsk entry={entry} hasNext={hasNext} />;
    case "workflow-question":
      return <WorkflowAsk entry={entry} />;
    case "agent-sign-in":
      return (
        <AgentSignInCard
          environmentId={entry.environmentId}
          instanceId={entry.instanceId}
          agent={entry.agent}
          action={entry.action}
        />
      );
    case "provider-sign-in":
      return <ProviderSignInAsk entry={entry} />;
    case "device":
      return <DeviceAsk entry={entry} />;
    case "host-request":
      return (
        <>
          <p dir="auto">
            {gt`${{ computer: entry.request.reported.hostName }} asks to join your account.`}
          </p>
          <Row>
            <Button
              size="sm"
              aria-haspopup="dialog"
              onClick={() => reviewHostRequest(entry.accountId, entry.request)}
            >
              {gt`Check the code`}
            </Button>
          </Row>
        </>
      );
    case "computer":
      return <InItsWindow>{gt`${{ computer: entry.name }} wants to pair.`}</InItsWindow>;
    case "ssh-password":
      return <InItsWindow>{gt`${{ computer: entry.target }} asks for its password.`}</InItsWindow>;
    case "worktree-commands":
      return (
        <InItsWindow>
          {gt`${{ project: entry.project }} wants to run its setup commands.`}
        </InItsWindow>
      );
    case "relay-install":
      return <InItsWindow>{gt`A helper program has to be installed first.`}</InItsWindow>;
  }
}

/** The heading of a card that belongs to no chat. */
export function useOtherTitle(): (entry: NeedsYouOther) => string {
  const gt = useGT();
  return (entry) => {
    switch (entry.type) {
      case "worker-question":
        return entry.question.task;
      case "workflow-question":
        return gt`Workflow`;
      case "agent-sign-in":
        return gt`Sign in to ${{ agent: entry.agent }}`;
      case "provider-sign-in":
        return gt`Sign in to ${{ agent: entry.provider }}`;
      case "device":
        return gt`New device`;
      case "host-request":
      case "computer":
        return gt`New computer`;
      case "ssh-password":
        return gt`Password for a computer`;
      case "worktree-commands":
        return gt`Setup commands`;
      case "relay-install":
        return gt`Install a helper`;
    }
  };
}
