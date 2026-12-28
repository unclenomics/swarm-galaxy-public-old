import { useAtomValue } from "@effect/atom-react";
import { toServerClock } from "@t3tools/client-runtime/clock";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  requestSecondsLeft,
  secretRequestFailureMessage,
} from "@t3tools/client-runtime/secret-request";
import {
  formFieldAnswer,
  formFieldProblemMessage,
  initialFormValues,
  type FormFieldProblem,
  type PendingUserInputAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import {
  derivePendingThreadRequests,
  splitRequestCards,
  type ThreadUserInputQuestion,
} from "@t3tools/client-runtime/state/thread-requests";
import type { AcpRegistryUrlAuthAction } from "@t3tools/contracts/acpRegistry";
import { AuthOrchestrationOperateScope, AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { secretRequestPageUrl } from "@t3tools/contracts/secretRequest";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowUpRightIcon,
  ClipboardListIcon,
  GlobeIcon,
  KeyRoundIcon,
  LogInIcon,
} from "lucide-react";
import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { keepFocusInForm } from "~/lib/privateTyping";

import { textDirection } from "~/textDirection";
import { formatProviderDriverKindLabel } from "../../providerModels";
import { useNowSecond } from "../../hooks/useNowSecond";
import { useThreadStructureValue } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { InputGroup, InputGroupInput } from "../ui/input-group";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { RequestCardKind, SecretRequestField } from "./SecretRequestCard";

type RequestCards = ReturnType<typeof splitRequestCards>;
type FormRequest = RequestCards["forms"][number];
type LinkRequest = RequestCards["links"][number];

const QUIET = { reportFailure: false, reportDefect: false } as const;
/** More choices than this open as a list instead of standing on the card. */
const MAX_LISTED_CHOICES = 6;
const NO_ANSWER = "";

const selectRequestCards = (structure: ThreadStructure | null) => {
  if (structure === null) return null;
  const { forms, links } = splitRequestCards(derivePendingThreadRequests(structure));
  return { forms, links, providerInstanceId: structure.thread.providerInstanceId };
};

/**
 * What a connected tool or the agent itself waits on that isn't a plain question: a form, a page to
 * open, a sign-in. They stand below the messages, outside the message box.
 */
export function ThreadToolRequests(props: { readonly threadRef: ScopedThreadRef | null }) {
  const { threadRef } = props;
  const cards = useThreadStructureValue(threadRef, selectRequestCards);
  if (threadRef === null || cards === null) return null;
  const { environmentId, threadId } = threadRef;
  return (
    <>
      {cards.forms.map((request) => (
        <RequestCardLane key={request.requestId}>
          <ToolFormCard environmentId={environmentId} threadId={threadId} request={request} />
        </RequestCardLane>
      ))}
      {cards.links.map((request) => (
        <RequestCardLane key={request.requestId}>
          <ToolLinkCard environmentId={environmentId} threadId={threadId} request={request} />
        </RequestCardLane>
      ))}
      <AgentSignIn environmentId={environmentId} instanceId={cards.providerInstanceId} />
    </>
  );
}

function RequestCardLane(props: { readonly children: ReactNode }) {
  return (
    <div className="messages-timeline-row-frame">
      <div className="chat-content-lane overflow-x-clip py-1.5" data-timeline-root="true">
        {props.children}
      </div>
    </div>
  );
}

const CARD_CLASS =
  "flex min-w-0 flex-col gap-2.5 rounded-xl border border-border/60 bg-card p-3 text-sm";

function useSend() {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Enter and click can both submit before a render.
  const inFlight = useRef(false);
  /** Stays busy after a success: the card goes once the server says the request is answered. */
  const send = async (
    run: () => Promise<AtomCommandResult<unknown, unknown>>,
    describe: (failure: unknown) => string,
  ) => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setSending(true);
    setError(null);
    const result = await run();
    if (result._tag === "Success") return true;
    inFlight.current = false;
    // The fields are back at once, so the caret can return to them.
    flushSync(() => {
      setSending(false);
      if (!isAtomCommandInterrupted(result)) setError(describe(squashAtomCommandFailure(result)));
    });
    return false;
  };
  const fail = (message: string) => {
    inFlight.current = false;
    setSending(false);
    setError(message);
  };
  return { sending, error, send, fail };
}

type FormValues = Readonly<Record<string, PendingUserInputAnswer>>;

export function ToolFormCard(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly request: FormRequest;
}) {
  const { environmentId, threadId, request } = props;
  const { questions, form } = request;
  const gt = useGT();
  const messages = useMessages();
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  // A failure's cause holds the typed values; keep it out of the console.
  const answerSecret = useAtomCommand(serverEnvironment.answerSecretRequest, {
    label: "answer a private question",
    ...QUIET,
  });
  const respond = useOrchestrationCommand(threadEnvironment.respondToUserInput, QUIET);
  const decide = useOrchestrationCommand(threadEnvironment.respondToApproval, QUIET);
  const dismiss = useOrchestrationCommand(threadEnvironment.dismissUserInput, QUIET);
  const [values, setValues] = useState<FormValues>(() => initialFormValues(questions));
  const [showProblems, setShowProblems] = useState(false);
  const { sending, error, send } = useSend();
  const lost = request.responseCapability === "not_resumable";
  // The agent moved on: a plain answer still reaches it as a message, a secret must not.
  const late = request.responseCapability === "message";
  const disabled = sending || lost || !canOperate;
  const fieldsOff = disabled || (late && form.secret);
  const canSend = !fieldsOff;

  const checked = questions.map((question) => ({
    question,
    result: formFieldAnswer(question, values[question.id]),
  }));
  const describe = (failure: unknown) =>
    form.secret
      ? secretRequestFailureMessage(failure, messages)
      : (thrownErrorMessage(failure, messages) ?? gt`Could not send the form. Try again.`);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSend) return;
    const invalid = checked.findIndex(({ result }) => result.answer === null);
    if (invalid !== -1) {
      setShowProblems(true);
      const fields = formRef.current?.querySelectorAll<HTMLElement>("[data-request-field]");
      fields
        ?.item(invalid)
        .querySelector<HTMLElement>("input, button, [role=radio], [role=checkbox]")
        ?.focus();
      return;
    }
    const answers: Record<string, string | string[]> = Object.fromEntries(
      checked.flatMap(({ question, result }) =>
        result.answer === null
          ? []
          : [[question.id, typeof result.answer === "string" ? result.answer : [...result.answer]]],
      ),
    );
    if (!form.secret) {
      const returnFocus = keepFocusInForm(formRef.current);
      const sent = await send(
        () =>
          respond({ environmentId, input: { threadId, requestId: request.requestId, answers } }),
        describe,
      );
      if (!sent) returnFocus();
      return;
    }
    // A password field that leaves the page with text in it can prompt to save a login, so the
    // hidden fields are emptied before the card closes; a failed answer puts them back.
    const typed = values;
    const returnFocus = keepFocusInForm(formRef.current);
    const secretIds = new Set(questions.filter(({ secret }) => secret).map(({ id }) => id));
    setValues(Object.fromEntries(Object.entries(typed).filter(([id]) => !secretIds.has(id))));
    const sent = await send(
      () =>
        answerSecret({
          environmentId,
          input: {
            threadId,
            turnItemId: form.turnItemId,
            answer: { type: "question", answers },
          },
        }),
      describe,
    );
    if (sent) return;
    flushSync(() => setValues(typed));
    returnFocus();
  };
  const decline = async () => {
    const returnFocus = keepFocusInForm(formRef.current);
    const sent = await send(
      () =>
        late
          ? dismiss({ environmentId, input: { threadId, requestId: request.requestId } })
          : decide({
              environmentId,
              input: { threadId, requestId: request.requestId, decision: "decline" },
            }),
      describe,
    );
    if (!sent) returnFocus();
  };

  const { tool } = form;
  return (
    <form
      ref={formRef}
      data-tool-request="form"
      tabIndex={-1}
      aria-labelledby={`${formId}-title`}
      className={`${CARD_CLASS} outline-none`}
      onSubmit={(event) => void submit(event)}
      autoComplete="off"
      noValidate
    >
      {tool === undefined ? (
        <RequestCardKind icon={KeyRoundIcon}>
          <T>Private question from the agent</T>
        </RequestCardKind>
      ) : (
        <RequestCardKind icon={ClipboardListIcon}>
          <T>Form from a connected tool</T>
        </RequestCardKind>
      )}
      <div className="flex min-w-0 flex-col gap-0.5">
        <p id={`${formId}-title`} className="font-medium wrap-anywhere text-foreground">
          {tool === undefined
            ? gt`The agent needs an answer it must not show`
            : gt`${{ tool: tool.server }} needs some details`}
        </p>
        {tool === undefined ? null : (
          <p
            dir={textDirection(tool.message)}
            className="wrap-anywhere whitespace-pre-line text-muted-foreground"
          >
            {tool.message}
          </p>
        )}
      </div>
      {questions.map((question, index) => {
        const { result } = checked[index]!;
        return (
          <FormField
            key={question.id}
            id={`${formId}-${index}`}
            question={question}
            hint={question.question === tool?.message ? null : question.question}
            value={values[question.id]}
            problem={showProblems && result.answer === null ? result.problem : null}
            disabled={fieldsOff}
            onChange={(value) => setValues((current) => ({ ...current, [question.id]: value }))}
          />
        );
      })}
      {form.secret ? (
        <p className="text-xs text-muted-foreground">
          {tool === undefined ? (
            <T>
              Hidden answers go to the agent for this one question. They are not kept in the chat.
            </T>
          ) : (
            gt`Hidden answers go to ${{ tool: tool.server }} once. They are not kept in the chat.`
          )}
        </p>
      ) : null}
      {lost ? (
        <p className="text-xs text-warning-foreground">
          <T>The agent stopped before you answered, so this can't be sent any more.</T>
        </p>
      ) : late && form.secret ? (
        <p className="text-xs text-warning-foreground">
          <T>The agent stopped waiting for this secret, so it can't be sent any more.</T>
        </p>
      ) : null}
      <RequestCardActions error={error}>
        <Button type="submit" size="sm" disabled={!canSend}>
          <T>Send</T>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => void decline()}
        >
          <T>Decline</T>
        </Button>
      </RequestCardActions>
    </form>
  );
}

function RequestCardActions(props: {
  readonly error: string | null;
  readonly children: ReactNode;
}) {
  return (
    <>
      {props.error === null ? null : (
        <p role="alert" className="text-xs wrap-anywhere text-destructive">
          {props.error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">{props.children}</div>
    </>
  );
}

type FormOption = ThreadUserInputQuestion["options"][number];

const optionValue = (option: FormOption) => option.value ?? option.label;
/** A yes or no field arrives as `true` and `false`, described in words. */
const optionLabel = (option: FormOption) =>
  option.value === option.label && (option.value === "true" || option.value === "false")
    ? option.description
    : option.label;

function FormField(props: {
  readonly id: string;
  readonly question: ThreadUserInputQuestion;
  readonly hint: string | null;
  readonly value: PendingUserInputAnswer | undefined;
  readonly problem: FormFieldProblem | null;
  readonly disabled: boolean;
  readonly onChange: (value: PendingUserInputAnswer) => void;
}) {
  const { id, question, hint, problem } = props;
  const gt = useGT();
  const messages = useMessages();
  const labelId = `${id}-label`;
  const noteId = `${id}-note`;
  const optional = question.required === false;
  const label = optional ? gt`${{ label: question.header }} (optional)` : question.header;
  const typed = question.options.length === 0;
  const note = problem === null ? hint : formFieldProblemMessage(problem, question, messages);
  const shared = {
    id,
    labelId,
    question,
    value: props.value,
    disabled: props.disabled,
    invalid: problem !== null,
    describedBy: note === null ? undefined : noteId,
    onChange: props.onChange,
  };
  return (
    <div data-request-field className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-1">
      {typed ? (
        <label
          id={labelId}
          htmlFor={id}
          dir={textDirection(question.header)}
          className="min-w-0 basis-28 pt-1 text-muted-foreground wrap-anywhere"
        >
          {label}
        </label>
      ) : (
        <p
          id={labelId}
          dir={textDirection(question.header)}
          className="min-w-0 basis-28 pt-1 text-muted-foreground wrap-anywhere"
        >
          {label}
        </p>
      )}
      <div className="flex min-w-48 flex-1 flex-col gap-1">
        {typed ? <TypedField {...shared} label={label} /> : <ChoiceField {...shared} />}
        {note === null ? null : (
          <p
            id={noteId}
            dir={textDirection(note)}
            className={
              problem === null
                ? "text-xs wrap-anywhere text-muted-foreground"
                : "text-xs wrap-anywhere text-destructive"
            }
          >
            {note}
          </p>
        )}
      </div>
    </div>
  );
}

interface FieldControlProps {
  readonly id: string;
  readonly labelId: string;
  readonly question: ThreadUserInputQuestion;
  readonly value: PendingUserInputAnswer | undefined;
  readonly disabled: boolean;
  readonly invalid: boolean;
  readonly describedBy: string | undefined;
  readonly onChange: (value: PendingUserInputAnswer) => void;
}

const INPUT_MODES: Readonly<Record<string, "decimal" | "numeric" | "email" | "url">> = {
  number: "decimal",
  integer: "numeric",
  email: "email",
  url: "url",
};

function TypedField(props: FieldControlProps & { readonly label: string }) {
  const { question } = props;
  const text = typeof props.value === "string" ? props.value : "";
  if (question.secret === true) {
    return (
      <SecretRequestField
        id={props.id}
        input={{
          key: question.id,
          label: props.label,
          labelDirection: textDirection(question.header),
          placeholder: "",
          secret: true,
          optional: question.required === false,
        }}
        label={undefined}
        prefix={null}
        value={text}
        disabled={props.disabled}
        invalid={props.invalid}
        describedBy={props.describedBy}
        onChange={props.onChange}
      />
    );
  }
  const inputMode = question.valueType === undefined ? undefined : INPUT_MODES[question.valueType];
  return (
    <InputGroup>
      <InputGroupInput
        id={props.id}
        type={question.valueType === "date" ? "date" : "text"}
        {...(inputMode === undefined ? {} : { inputMode })}
        autoComplete="off"
        value={text}
        disabled={props.disabled}
        aria-required={question.required !== false}
        aria-invalid={props.invalid || undefined}
        aria-describedby={props.describedBy}
        onChange={(event) => props.onChange(event.currentTarget.value)}
      />
    </InputGroup>
  );
}

function ChoiceField(props: FieldControlProps) {
  const { question, onChange } = props;
  const gt = useGT();
  if (question.multiSelect) {
    const selected = typeof props.value === "object" ? props.value : [];
    return (
      <div
        role="group"
        aria-labelledby={props.labelId}
        aria-describedby={props.describedBy}
        className="flex flex-col gap-1.5 pt-1"
      >
        {question.options.map((option) => {
          const value = optionValue(option);
          return (
            <label key={value} className="flex min-w-0 items-start gap-2">
              <Checkbox
                className="mt-0.5"
                checked={selected.includes(value)}
                disabled={props.disabled}
                onCheckedChange={(checked) =>
                  onChange(
                    checked ? [...selected, value] : selected.filter((entry) => entry !== value),
                  )
                }
              />
              <OptionText option={option} />
            </label>
          );
        })}
      </div>
    );
  }

  const text = typeof props.value === "string" ? props.value : "";
  const chosen = question.options.find((option) => optionValue(option) === text);
  const optional = question.required === false;
  const noAnswer = gt`No answer`;
  const current = chosen === undefined ? (optional && text === "" ? NO_ANSWER : null) : text;
  const control =
    question.options.length > MAX_LISTED_CHOICES ? (
      <Select
        value={current}
        disabled={props.disabled}
        onValueChange={(next) => onChange(next ?? NO_ANSWER)}
      >
        <SelectTrigger
          aria-labelledby={props.labelId}
          aria-describedby={props.describedBy}
          aria-invalid={props.invalid || undefined}
        >
          <SelectValue placeholder={gt`Choose one`}>
            {chosen === undefined ? (current === null ? undefined : noAnswer) : optionLabel(chosen)}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup align="start" alignItemWithTrigger={false}>
          {optional ? <SelectItem value={NO_ANSWER}>{noAnswer}</SelectItem> : null}
          {question.options.map((option) => (
            <SelectItem key={optionValue(option)} value={optionValue(option)}>
              {optionLabel(option)}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    ) : (
      <RadioGroup
        className="mt-1"
        value={current}
        disabled={props.disabled}
        aria-labelledby={props.labelId}
        aria-describedby={props.describedBy}
        aria-invalid={props.invalid || undefined}
        onValueChange={(next) => onChange(typeof next === "string" ? next : NO_ANSWER)}
      >
        {question.options.map((option) => (
          <label key={optionValue(option)} className="flex min-w-0 items-start gap-2">
            <Radio value={optionValue(option)} className="mt-0.5" />
            <OptionText option={option} />
          </label>
        ))}
        {optional ? (
          <label className="flex min-w-0 items-start gap-2">
            <Radio value={NO_ANSWER} className="mt-0.5" />
            <span className="text-muted-foreground">{noAnswer}</span>
          </label>
        ) : null}
      </RadioGroup>
    );
  if (question.allowCustomAnswer === false) return control;
  const custom = chosen === undefined ? text : "";
  const customLabel = gt`Another answer`;
  return (
    <>
      {control}
      {question.secret === true ? (
        <SecretRequestField
          id={props.id}
          input={{
            key: question.id,
            label: customLabel,
            labelDirection: undefined,
            placeholder: customLabel,
            secret: true,
            optional: true,
          }}
          label={undefined}
          prefix={null}
          value={custom}
          disabled={props.disabled}
          invalid={props.invalid}
          describedBy={props.describedBy}
          onChange={onChange}
        />
      ) : (
        <InputGroup>
          <InputGroupInput
            id={props.id}
            aria-label={customLabel}
            placeholder={customLabel}
            autoComplete="off"
            value={custom}
            disabled={props.disabled}
            onChange={(event) => onChange(event.currentTarget.value)}
          />
        </InputGroup>
      )}
    </>
  );
}

function OptionText(props: { readonly option: FormOption }) {
  const label = optionLabel(props.option);
  const { description } = props.option;
  return (
    <span className="flex min-w-0 flex-col" dir={textDirection(label)}>
      <span className="wrap-anywhere text-foreground">{label}</span>
      {description === label || description === props.option.label ? null : (
        <span className="text-xs wrap-anywhere text-muted-foreground">{description}</span>
      )}
    </span>
  );
}

/** The page's host, which says where it leads, over its whole address. */
function PageAddress(props: { readonly page: URL }) {
  return (
    <p dir="ltr" className="min-w-0 text-xs text-muted-foreground">
      <span className="block font-medium text-foreground">{props.page.host}</span>
      <code className="font-mono break-all">{props.page.href}</code>
    </p>
  );
}

/**
 * Opens only on a press. Pages from tools and agents are never opened for the user. It stays a link
 * while the answer is sent: a link that leaves the page during its own press opens nothing.
 */
function OpenPageButton(props: {
  readonly page: URL;
  readonly disabled: boolean;
  readonly onOpen: () => void;
}) {
  const label = (
    <>
      <T>Open page</T>
      <ArrowUpRightIcon aria-hidden />
    </>
  );
  return props.disabled ? (
    <Button size="sm" disabled>
      {label}
    </Button>
  ) : (
    <Button
      size="sm"
      render={
        <a
          href={props.page.href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={props.onOpen}
        />
      }
    >
      {label}
    </Button>
  );
}

export function ToolLinkCard(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly request: LinkRequest;
}) {
  const { environmentId, threadId, request } = props;
  const gt = useGT();
  const messages = useMessages();
  const titleId = useId();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const decide = useOrchestrationCommand(threadEnvironment.respondToApproval, QUIET);
  const { sending, error, send } = useSend();
  const page = secretRequestPageUrl(request.link.url);
  const lost = request.responseCapability !== "live";
  const disabled = sending || lost || !canOperate;
  const answer = (decision: "accept" | "decline") =>
    void send(
      () => decide({ environmentId, input: { threadId, requestId: request.requestId, decision } }),
      (failure) =>
        thrownErrorMessage(failure, messages) ?? gt`Could not answer the tool. Try again.`,
    );
  const tool = request.appName ?? gt`A connected tool`;
  return (
    <div role="group" data-tool-request="link" aria-labelledby={titleId} className={CARD_CLASS}>
      <RequestCardKind icon={GlobeIcon}>
        <T>Page from a connected tool</T>
      </RequestCardKind>
      <div className="flex min-w-0 flex-col gap-0.5">
        <p id={titleId} className="font-medium wrap-anywhere text-foreground">
          {gt`${{ tool }} wants you to open a page`}
        </p>
        {request.detail ? (
          <p
            dir={textDirection(request.detail)}
            className="wrap-anywhere whitespace-pre-line text-muted-foreground"
          >
            {request.detail}
          </p>
        ) : null}
      </div>
      {page === null ? (
        <p className="text-xs text-warning-foreground">
          <T>This isn't a web address that is safe to open.</T>
        </p>
      ) : (
        <PageAddress page={page} />
      )}
      {lost ? (
        <p className="text-xs text-warning-foreground">
          <T>The agent stopped before you answered, so this can't be sent any more.</T>
        </p>
      ) : null}
      <RequestCardActions error={error}>
        {page === null ? null : (
          <OpenPageButton
            page={page}
            disabled={lost || !canOperate}
            onOpen={() => answer("accept")}
          />
        )}
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => answer("decline")}>
          <T>Decline</T>
        </Button>
      </RequestCardActions>
    </div>
  );
}

function AgentSignIn(props: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
}) {
  const { environmentId, instanceId } = props;
  const provider = useAtomValue(serverEnvironment.providersValueAtom(environmentId), (providers) =>
    providers?.find((candidate) => candidate.instanceId === instanceId),
  );
  const action = provider?.auth.action;
  if (provider === undefined || action === undefined) return null;
  return (
    <RequestCardLane key={action.elicitationId}>
      <AgentSignInCard
        environmentId={environmentId}
        instanceId={instanceId}
        agent={provider.displayName?.trim() || formatProviderDriverKindLabel(provider.driver)}
        action={action}
      />
    </RequestCardLane>
  );
}

export function AgentSignInCard(props: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly agent: string;
  readonly action: AcpRegistryUrlAuthAction;
}) {
  const { environmentId, instanceId, agent, action } = props;
  const gt = useGT();
  const messages = useMessages();
  const titleId = useId();
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const accept = useAtomCommand(serverEnvironment.acceptAcpRegistryUrlAuth, QUIET);
  const decline = useAtomCommand(serverEnvironment.declineAcpRegistryUrlAuth, QUIET);
  const { sending, error, send, fail } = useSend();
  const secondsLeft = requestSecondsLeft(
    action.expiresAt,
    toServerClock(environmentId, useNowSecond()),
  );
  const page = secretRequestPageUrl(action.url);
  const expired = secondsLeft === 0;
  const disabled = sending || expired || !canManage;
  const input = { environmentId, input: { instanceId, elicitationId: action.elicitationId } };
  const describe = (failure: unknown) =>
    thrownErrorMessage(failure, messages) ?? gt`Could not continue the sign-in. Try again.`;
  const tooLate = gt`This sign-in link has closed. Ask the agent to try again.`;
  const answer = async (choice: "accept" | "decline") => {
    let reached = true;
    const sent = await send(async () => {
      if (choice === "accept") {
        const result = await accept(input);
        reached = result._tag !== "Success" || result.value.accepted;
        return result;
      }
      const result = await decline(input);
      reached = result._tag !== "Success" || result.value.declined;
      return result;
    }, describe);
    if (sent && !reached) fail(tooLate);
  };
  return (
    <div role="group" data-tool-request="sign-in" aria-labelledby={titleId} className={CARD_CLASS}>
      <RequestCardKind icon={LogInIcon} secondsLeft={secondsLeft}>
        <T>An agent wants you to sign in</T>
      </RequestCardKind>
      <div className="flex min-w-0 flex-col gap-0.5">
        <p id={titleId} className="font-medium wrap-anywhere text-foreground">
          <T>
            <Var>{agent}</Var> needs you to sign in
          </T>
        </p>
        {action.message.trim() === "" ? null : (
          <p
            dir={textDirection(action.message)}
            className="wrap-anywhere whitespace-pre-line text-muted-foreground"
          >
            {action.message}
          </p>
        )}
      </div>
      {page === null ? (
        <p className="text-xs text-warning-foreground">
          <T>This isn't a web address that is safe to open.</T>
        </p>
      ) : (
        <PageAddress page={page} />
      )}
      {canManage ? null : (
        <p className="text-xs text-warning-foreground">
          <T>This connection can't sign agents in. Use the computer the agent runs on.</T>
        </p>
      )}
      <RequestCardActions error={error ?? (expired ? tooLate : null)}>
        {page === null ? null : (
          <OpenPageButton
            page={page}
            disabled={expired || !canManage}
            onOpen={() => void answer("accept")}
          />
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => void answer("decline")}
        >
          <T>Decline</T>
        </Button>
      </RequestCardActions>
    </div>
  );
}
