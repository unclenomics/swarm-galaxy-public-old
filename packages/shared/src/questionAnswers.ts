import type { OrchestrationV2UserInputQuestion } from "@t3tools/contracts/orchestrationV2";
import type { UserInputAttachmentAnswerPayload } from "@t3tools/contracts/providerPolicy";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

import { composerContextProviderTextForDisplay } from "./composerContextReferences.ts";

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

type AnsweredQuestion = Pick<OrchestrationV2UserInputQuestion, "id" | "options">;

export function getQuestionAnswerText(
  value: unknown,
  question?: Pick<AnsweredQuestion, "options">,
): string {
  if (typeof value === "string") {
    // Options with an explicit value were submitted as that value, not their label.
    const option = question?.options.find((candidate) => candidate.value === value);
    // Answers holding context chips are stored in provider form.
    return option ? option.label : composerContextProviderTextForDisplay(value);
  }
  if (Array.isArray(value)) {
    return value
      .map((entry) => getQuestionAnswerText(entry, question))
      .filter(Boolean)
      .join(", ");
  }
  const nested = record(value);
  return nested ? getQuestionAnswerText(nested.answers, question) : "";
}

const ATTACHMENT_PATH_SUFFIX =
  /^("(?:[^"\\]|\\.)*")(?: \(text extracted to: "(?:[^"\\]|\\.)*"\))?$/;

// Stored files are named by the server-made attachment id, so typed text that only names the file is kept.
function isStoredAttachmentPath(quoted: string, attachmentId: string): boolean {
  let fileName: string | undefined;
  try {
    fileName = String(JSON.parse(quoted)).split(/[\\/]/).at(-1);
  } catch {
    return false;
  }
  return fileName === attachmentId || fileName?.startsWith(`${attachmentId}.`) === true;
}

type AnswerAttachment = UserInputAttachmentAnswerPayload["attachmentsByQuestionId"][string][number];

function isAttachmentPathBlock(text: string, attachments: readonly AnswerAttachment[]): boolean {
  const lines = text.split("\n");
  return (
    lines.length === attachments.length &&
    lines.every((line, index) => {
      const attachment = attachments[index];
      if (!attachment) return false;
      const prefix = `Attached ${attachment.type} ${JSON.stringify(attachment.name)}: `;
      if (!line.startsWith(prefix)) return false;
      const path = ATTACHMENT_PATH_SUFFIX.exec(line.slice(prefix.length))?.[1];
      return path !== undefined && isStoredAttachmentPath(path, attachment.id);
    })
  );
}

// Mirrors appendUserInputAttachmentPaths in apps/server/src/provider/userInputAttachments.ts.
function stripAttachmentPathLines(
  value: unknown,
  attachments: readonly AnswerAttachment[] | undefined,
): unknown {
  if (!attachments || attachments.length === 0) return value;
  if (typeof value === "string") {
    if (isAttachmentPathBlock(value, attachments)) return "";
    const lines = value.split("\n");
    const start = lines.length - attachments.length;
    return start >= 2 &&
      lines[start - 1] === "" &&
      isAttachmentPathBlock(lines.slice(start).join("\n"), attachments)
      ? lines.slice(0, start - 1).join("\n")
      : value;
  }
  if (!Array.isArray(value)) return value;
  const last = value.at(-1);
  if (typeof last !== "string" || !isAttachmentPathBlock(last, attachments)) return value;
  return value.length === 1 ? "" : value.slice(0, -1);
}

/** Each answered question as an answered question card shows it. */
export function questionAnswerEntries(
  answer: UserInputAttachmentAnswerPayload,
  questions: readonly OrchestrationV2UserInputQuestion[] | undefined,
) {
  const ids = new Set([
    ...Object.keys(answer.questionTextById ?? {}),
    ...Object.keys(answer.answers),
    ...Object.keys(answer.attachmentsByQuestionId),
  ]);
  return Array.from(ids, (id) => {
    const question = questions?.find((candidate) => candidate.id === id);
    const value = stripAttachmentPathLines(answer.answers[id], answer.attachmentsByQuestionId[id]);
    return {
      id,
      question: answer.questionTextById?.[id] || question?.question,
      text: getQuestionAnswerText(value, question),
      // Shown as translated copy, not as the answer's own text.
      noneSelected: Boolean(
        question?.multiSelect && !question.required && Array.isArray(value) && value.length === 0,
      ),
      attachments: answer.attachmentsByQuestionId[id] ?? [],
    };
  });
}

/** The question fields that decide which answers fit it. */
export interface AnswerableQuestion {
  readonly options: ReadonlyArray<{ readonly label: string; readonly value?: string | undefined }>;
  readonly multiSelect?: boolean | undefined;
  readonly minSelections?: number | undefined;
  readonly maxSelections?: number | undefined;
  readonly allowCustomAnswer?: boolean | undefined;
  readonly required?: boolean | undefined;
  readonly valueType?: string | undefined;
}

// Provider option values stay exact, including whitespace. Only options without a value match by label.
export function resolveQuestionOptionValue(
  question: AnswerableQuestion,
  value: string,
): string | null {
  if (question.options.some((option) => option.value === value)) {
    return value;
  }

  const label = value.trim();
  return label.length > 0 &&
    question.options.some((option) => option.value === undefined && option.label.trim() === label)
    ? label
    : null;
}

/** The selections that name an offered option, deduplicated, in selection order. */
export function normalizeSelectedOptionValues(
  question: AnswerableQuestion,
  value: ReadonlyArray<string> | undefined,
): ReadonlyArray<string> {
  if (!Array.isArray(value)) {
    return [];
  }

  return Array.from(
    new Set(
      value
        .map((entry) => resolveQuestionOptionValue(question, entry))
        .filter((entry): entry is string => entry !== null),
    ),
  );
}

/** Why a form's field cannot be sent as it stands. */
export type FormFieldProblem =
  | "required"
  | "selections"
  | "tooManySelections"
  | "number"
  | "integer"
  | "email"
  | "url"
  | "date";

/** Whether checking `count` options, at least one, is too few or too many. */
export function selectionCountProblem(
  question: AnswerableQuestion,
  count: number,
): "selections" | "tooManySelections" | null {
  if (count < (question.minSelections ?? 1)) return "selections";
  return question.maxSelections !== undefined && count > question.maxSelections
    ? "tooManySelections"
    : null;
}

const FORM_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isUrl(value: string): boolean {
  // React Native's URL has no `canParse`.
  try {
    return new URL(value).href !== "";
  } catch {
    return false;
  }
}

export function formValueProblem(
  value: string,
  valueType: string | undefined,
): FormFieldProblem | null {
  switch (valueType) {
    case "number":
      return Number.isFinite(Number(value)) ? null : "number";
    case "integer":
      return Number.isSafeInteger(Number(value)) ? null : "integer";
    case "email":
      return /^[^\s@]+@[^\s@]+$/.test(value) ? null : "email";
    case "url":
      return isUrl(value) ? null : "url";
    case "date": {
      // A day past the month's end parses as one in the next month.
      const day = FORM_DATE.test(value) ? DateTime.make(`${value}T00:00:00Z`) : Option.none();
      return Option.isSome(day) && DateTime.formatIsoDateUtc(day.value) === value ? null : "date";
    }
    default:
      return null;
  }
}

/** One field of a form that shows its questions together, checked before it is sent and taken. */
export function formFieldAnswer(
  question: AnswerableQuestion,
  value: string | ReadonlyArray<string> | undefined,
):
  | { readonly answer: string | ReadonlyArray<string> }
  | { readonly answer: null; readonly problem: FormFieldProblem } {
  if (question.multiSelect) {
    const selected = normalizeSelectedOptionValues(
      question,
      typeof value === "string" ? [value] : value,
    );
    if (selected.length === 0) {
      return question.required ? { answer: null, problem: "required" } : { answer: [] };
    }
    const problem = selectionCountProblem(question, selected.length);
    return problem === null ? { answer: selected } : { answer: null, problem };
  }
  const text = typeof value === "string" ? value : "";
  const option = question.options.length === 0 ? null : resolveQuestionOptionValue(question, text);
  if (option !== null) return { answer: option };
  const typed = question.allowCustomAnswer === false ? "" : text.trim();
  if (typed === "") {
    return question.required === false ? { answer: "" } : { answer: null, problem: "required" };
  }
  const problem = formValueProblem(typed, question.valueType);
  return problem === null ? { answer: typed } : { answer: null, problem };
}
