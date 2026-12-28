import {
  type FormFieldProblem,
  formValueProblem,
  normalizeSelectedOptionValues,
  resolveQuestionOptionValue,
  selectionCountProblem,
} from "@t3tools/shared/questionAnswers";
import { mSource, msg, type M } from "gt-i18n";

export {
  type FormFieldProblem,
  formFieldAnswer,
  normalizeSelectedOptionValues,
} from "@t3tools/shared/questionAnswers";

/** The question fields answer handling reads. Web and mobile question types both fit it. */
export interface PendingUserInputQuestion {
  readonly id: string;
  readonly options: ReadonlyArray<{ readonly label: string; readonly value?: string | undefined }>;
  readonly multiSelect?: boolean | undefined;
  readonly minSelections?: number | undefined;
  readonly maxSelections?: number | undefined;
  readonly allowCustomAnswer?: boolean | undefined;
  readonly initialAnswer?: string | undefined;
  readonly required?: boolean | undefined;
  readonly secret?: boolean | undefined;
  readonly valueType?: string | undefined;
}

export interface PendingUserInputDraftAnswer {
  readonly selectedOptionValues?: ReadonlyArray<string>;
  readonly customAnswer?: string;
  readonly attachmentCount?: number;
  readonly attachmentsBlocked?: boolean;
  /** The text answers a secret question, so it never moves into a message or a saved draft. */
  readonly secret?: true;
}

export type PendingUserInputAnswer = string | ReadonlyArray<string>;

function normalizeDraftAnswer(value: string | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** The answer to submit for one question, or null while it is unanswered. */
export function resolvePendingUserInputAnswer(
  question: PendingUserInputQuestion,
  draft: PendingUserInputDraftAnswer | undefined,
): PendingUserInputAnswer | null {
  if (draft?.attachmentsBlocked) return null;
  // Text or attachments cannot stand in for a required minimum of checked options.
  const selectionsRequired =
    question.multiSelect === true &&
    question.required === true &&
    question.minSelections !== undefined;
  const customAnswer =
    question.allowCustomAnswer === false
      ? null
      : question.initialAnswer !== undefined
        ? (draft?.customAnswer ?? null)
        : normalizeDraftAnswer(draft?.customAnswer);
  if (customAnswer !== null && customAnswer.length > 0 && !selectionsRequired) {
    // The tool drops a value of the wrong kind, and the whole form with it.
    if (formValueProblem(customAnswer.trim(), question.valueType) !== null) return null;
    return customAnswer;
  }
  if (question.required === false && question.options.length === 0) {
    return "";
  }

  const selectedOptionValues = normalizeSelectedOptionValues(question, draft?.selectedOptionValues);
  const fallback =
    customAnswer ??
    (question.allowCustomAnswer !== false && (draft?.attachmentCount ?? 0) > 0 ? "" : null);
  if (question.multiSelect) {
    // Checking nothing answers "none of these" unless the provider requires a choice.
    if (selectedOptionValues.length === 0) {
      return selectionsRequired ? null : (fallback ?? (question.required ? null : []));
    }
    return selectionCountProblem(question, selectedOptionValues.length) === null
      ? selectedOptionValues
      : null;
  }
  return selectedOptionValues[0] ?? fallback;
}

export function setPendingUserInputCustomAnswer(
  question: PendingUserInputQuestion,
  draft: PendingUserInputDraftAnswer | undefined,
  customAnswer: string,
): PendingUserInputDraftAnswer {
  if (question.allowCustomAnswer === false) {
    return draft ?? {};
  }

  const selectedOptionValues =
    question.initialAnswer !== undefined || customAnswer.trim().length > 0
      ? undefined
      : normalizeSelectedOptionValues(question, draft?.selectedOptionValues);
  return {
    customAnswer,
    ...(question.secret === true ? { secret: true as const } : {}),
    ...(selectedOptionValues && selectedOptionValues.length > 0 ? { selectedOptionValues } : {}),
  };
}

export function isPendingUserInputOptionSelected(
  question: PendingUserInputQuestion,
  draft: PendingUserInputDraftAnswer | undefined,
  optionValue: string,
): boolean {
  if (question.allowCustomAnswer !== false && normalizeDraftAnswer(draft?.customAnswer)) {
    return false;
  }

  const resolvedOptionValue = resolveQuestionOptionValue(question, optionValue);
  return (
    resolvedOptionValue !== null &&
    normalizeSelectedOptionValues(question, draft?.selectedOptionValues).includes(
      resolvedOptionValue,
    )
  );
}

/** Toggles an offered option. An unknown option returns the same draft. */
export function togglePendingUserInputOptionSelection(
  question: PendingUserInputQuestion,
  draft: PendingUserInputDraftAnswer | undefined,
  optionValue: string,
): PendingUserInputDraftAnswer {
  const resolvedOptionValue = resolveQuestionOptionValue(question, optionValue);
  if (resolvedOptionValue === null) {
    return draft ?? {};
  }

  if (question.multiSelect) {
    const selectedOptionValues = normalizeSelectedOptionValues(
      question,
      draft?.selectedOptionValues,
    );
    const nextSelectedOptionValues = selectedOptionValues.includes(resolvedOptionValue)
      ? selectedOptionValues.filter((value) => value !== resolvedOptionValue)
      : [...selectedOptionValues, resolvedOptionValue];

    return {
      customAnswer: "",
      ...(nextSelectedOptionValues.length > 0
        ? { selectedOptionValues: nextSelectedOptionValues }
        : {}),
    };
  }

  return {
    customAnswer: "",
    selectedOptionValues: [resolvedOptionValue],
  };
}

/**
 * The answers to submit keyed by question id, or null while a question still needs one.
 * An optional single choice left unselected is skipped: it gets no entry.
 */
export function buildPendingUserInputAnswers(
  questions: ReadonlyArray<PendingUserInputQuestion>,
  draftAnswers: Record<string, PendingUserInputDraftAnswer>,
): Record<string, PendingUserInputAnswer> | null {
  const entries: Array<[string, PendingUserInputAnswer]> = [];

  for (const question of questions) {
    const draft = draftAnswers[question.id];
    const answer = resolvePendingUserInputAnswer(question, draft);
    if (answer === null) {
      if (question.required === false && !draft?.attachmentsBlocked) continue;
      return null;
    }
    entries.push([question.id, answer]);
  }

  return Object.fromEntries(entries);
}

/** What is wrong with a typed answer, for a client that shows its questions one below another. */
export function draftAnswerProblem(
  question: PendingUserInputQuestion,
  draft: PendingUserInputDraftAnswer | undefined,
  resolve: M = mSource,
): string | null {
  const typed = draft?.customAnswer?.trim() ?? "";
  const problem = typed === "" ? null : formValueProblem(typed, question.valueType);
  return problem === null ? null : formFieldProblemMessage(problem, question, resolve);
}

export function formFieldProblemMessage(
  problem: FormFieldProblem,
  question: PendingUserInputQuestion,
  resolve: M = mSource,
): string {
  switch (problem) {
    case "required":
      return resolve(msg("Fill this in to send the form."));
    case "selections":
      return resolve(msg`Choose at least ${{ count: question.minSelections ?? 1 }}.`);
    case "tooManySelections":
      return resolve(msg`Choose at most ${{ count: question.maxSelections ?? 1 }}.`);
    case "number":
      return resolve(msg("Enter a number."));
    case "integer":
      return resolve(msg("Enter a whole number."));
    case "email":
      return resolve(msg("Enter an email address."));
    case "url":
      return resolve(msg("Enter a full web address, such as https://example.com."));
    case "date":
      return resolve(msg("Enter a date as year-month-day."));
  }
}

/** What each field starts with: the default the agent or tool gave it. */
export function initialFormValues(
  questions: ReadonlyArray<PendingUserInputQuestion>,
): Readonly<Record<string, PendingUserInputAnswer>> {
  return Object.fromEntries(
    questions.flatMap((question) =>
      question.initialAnswer === undefined || question.secret === true
        ? []
        : [
            [
              question.id,
              question.multiSelect ? [question.initialAnswer] : question.initialAnswer,
            ] as const,
          ],
    ),
  );
}
