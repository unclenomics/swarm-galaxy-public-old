import { describe, expect, it } from "vite-plus/test";

import {
  buildPendingUserInputAnswers,
  draftAnswerProblem,
  formFieldAnswer,
  initialFormValues,
  isPendingUserInputOptionSelected,
  resolvePendingUserInputAnswer,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
} from "./pendingUserInput.ts";

const singleSelectQuestion = {
  id: "scope",
  header: "Scope",
  question: "What should the plan target first?",
  options: [
    { label: "Orchestration-first", description: "Focus on orchestration first" },
    { label: "Node.js", description: "Reuse TypeScript" },
  ],
  multiSelect: false,
} as const;

const nativeChoiceQuestion = {
  id: "result",
  header: "Result",
  question: "Which result should be used?",
  options: [
    { value: " first\t", label: "Result", description: "First result" },
    { value: "second", label: "Result", description: "Second result" },
  ],
  allowCustomAnswer: false,
  multiSelect: false,
} as const;

describe("formFieldAnswer", () => {
  const text = { id: "field", options: [] };

  it.each([
    ["number", "4.5", "four"],
    ["integer", "4", "4.5"],
    ["email", "a@example.com", "a.example.com"],
    ["url", "https://example.com", "example"],
    ["date", "2026-02-28", "2026-02-30"],
  ])("accepts only a %s where the form asks for one", (valueType, good, bad) => {
    expect(formFieldAnswer({ ...text, valueType }, ` ${good} `)).toEqual({ answer: good });
    expect(formFieldAnswer({ ...text, valueType }, bad)).toEqual({
      answer: null,
      problem: valueType,
    });
  });

  it("asks for a required field and lets an optional one stay empty", () => {
    expect(formFieldAnswer(text, " ")).toEqual({ answer: null, problem: "required" });
    expect(formFieldAnswer({ ...text, required: false }, undefined)).toEqual({ answer: "" });
    expect(formFieldAnswer(nativeChoiceQuestion, "neither")).toEqual({
      answer: null,
      problem: "required",
    });
    expect(formFieldAnswer(nativeChoiceQuestion, " first\t")).toEqual({ answer: " first\t" });
  });

  it("holds a multiple choice to its fewest options", () => {
    const question = { ...nativeChoiceQuestion, multiSelect: true, minSelections: 2 };
    expect(formFieldAnswer(question, [])).toEqual({ answer: [] });
    expect(formFieldAnswer(question, ["second"])).toEqual({ answer: null, problem: "selections" });
    expect(formFieldAnswer(question, ["second", " first\t"])).toEqual({
      answer: ["second", " first\t"],
    });
  });

  it("holds a multiple choice to its most options", () => {
    const question = { ...nativeChoiceQuestion, multiSelect: true, maxSelections: 1 };
    expect(formFieldAnswer(question, ["second"])).toEqual({ answer: ["second"] });
    expect(formFieldAnswer(question, ["second", " first\t"])).toEqual({
      answer: null,
      problem: "tooManySelections",
    });
    expect(
      resolvePendingUserInputAnswer(question, { selectedOptionValues: ["second", " first\t"] }),
    ).toBeNull();
  });

  it("starts a form from its defaults, never a secret's", () => {
    expect(
      initialFormValues([
        { ...text, id: "name", initialAnswer: "practice" },
        { ...text, id: "key", initialAnswer: "practice", secret: true },
      ]),
    ).toEqual({ name: "practice" });
  });
});

describe("resolvePendingUserInputAnswer", () => {
  it("prefers a custom answer over selected options", () => {
    expect(
      resolvePendingUserInputAnswer(singleSelectQuestion, {
        selectedOptionValues: ["Orchestration-first"],
        customAnswer: "Keep the existing envelope for one release",
      }),
    ).toBe("Keep the existing envelope for one release");
  });

  it("holds back a typed answer the tool would drop", () => {
    const size = {
      id: "size",
      header: "Size",
      question: "How many people?",
      options: [],
      valueType: "integer",
    };
    expect(resolvePendingUserInputAnswer(size, { customAnswer: "two" })).toBeNull();
    expect(draftAnswerProblem(size, { customAnswer: "two" })).toBe("Enter a whole number.");
    expect(resolvePendingUserInputAnswer(size, { customAnswer: "2" })).toBe("2");
    expect(draftAnswerProblem(size, { customAnswer: "2" })).toBeNull();
    expect(draftAnswerProblem(size, undefined)).toBeNull();
  });

  it("lets an optional text question stay blank", () => {
    const textQuestion = { id: "notes", options: [] };
    expect(resolvePendingUserInputAnswer({ ...textQuestion, required: false }, undefined)).toBe("");
    expect(
      resolvePendingUserInputAnswer({ ...textQuestion, required: false }, { customAnswer: " " }),
    ).toBe("");
    expect(resolvePendingUserInputAnswer(textQuestion, { customAnswer: " " })).toBeNull();
    expect(
      resolvePendingUserInputAnswer({ ...textQuestion, required: true }, { customAnswer: "" }),
    ).toBeNull();
  });
});

describe("togglePendingUserInputOptionSelection", () => {
  it("selects and removes options with the same label independently", () => {
    const question = { ...nativeChoiceQuestion, multiSelect: true };
    const firstSelected = togglePendingUserInputOptionSelection(question, undefined, " first\t");
    const bothSelected = togglePendingUserInputOptionSelection(question, firstSelected, "second");

    expect(buildPendingUserInputAnswers([question], { result: bothSelected })).toEqual({
      result: [" first\t", "second"],
    });

    const secondSelected = togglePendingUserInputOptionSelection(
      question,
      bothSelected,
      " first\t",
    );
    expect(buildPendingUserInputAnswers([question], { result: secondSelected })).toEqual({
      result: ["second"],
    });
  });

  it("submits raw option values and leaves the draft alone for an unknown option", () => {
    const first = togglePendingUserInputOptionSelection(
      nativeChoiceQuestion,
      undefined,
      " first\t",
    );
    expect(isPendingUserInputOptionSelected(nativeChoiceQuestion, first, " first\t")).toBe(true);
    expect(isPendingUserInputOptionSelected(nativeChoiceQuestion, first, "second")).toBe(false);
    expect(buildPendingUserInputAnswers([nativeChoiceQuestion], { result: first })).toEqual({
      result: " first\t",
    });
    expect(togglePendingUserInputOptionSelection(nativeChoiceQuestion, first, "Result")).toBe(
      first,
    );
  });
});

describe("setPendingUserInputCustomAnswer", () => {
  it("rejects arbitrary text when the provider only accepts offered options", () => {
    expect(setPendingUserInputCustomAnswer(nativeChoiceQuestion, undefined, "Other")).toEqual({});
    expect(
      buildPendingUserInputAnswers([nativeChoiceQuestion], { result: { customAnswer: "Other" } }),
    ).toBeNull();
    expect(
      buildPendingUserInputAnswers([nativeChoiceQuestion], {
        result: { selectedOptionValues: ["second"], customAnswer: "stale draft" },
      }),
    ).toEqual({ result: "second" });
  });
});

const compatQuestion = {
  id: "compat",
  header: "Compat",
  question: "How strict should compatibility be?",
  options: [{ label: "Keep current envelope", description: "Preserve current wire format" }],
  multiSelect: false,
} as const;

describe("buildPendingUserInputAnswers", () => {
  it("returns a canonical answer map for complete prompts", () => {
    expect(
      buildPendingUserInputAnswers([singleSelectQuestion, compatQuestion], {
        scope: { selectedOptionValues: ["Orchestration-first"] },
        compat: { customAnswer: "Keep the current envelope for one release window" },
      }),
    ).toEqual({
      scope: "Orchestration-first",
      compat: "Keep the current envelope for one release window",
    });
  });

  it("answers a multi-select question with no options checked as an empty list", () => {
    const extrasQuestion = {
      id: "extras",
      header: "Extras",
      question: "Which extras do you want?",
      options: [{ label: "Lint" }, { label: "Tests" }, { label: "CI" }],
      multiSelect: true,
    } as const;
    const uncheckedAgain = togglePendingUserInputOptionSelection(
      extrasQuestion,
      togglePendingUserInputOptionSelection(extrasQuestion, undefined, "Lint"),
      "Lint",
    );
    const scope = { selectedOptionValues: ["Node.js"] };

    expect(buildPendingUserInputAnswers([singleSelectQuestion, extrasQuestion], { scope })).toEqual(
      { scope: "Node.js", extras: [] },
    );
    expect(
      buildPendingUserInputAnswers([singleSelectQuestion, extrasQuestion], {
        scope,
        extras: uncheckedAgain,
      }),
    ).toEqual({ scope: "Node.js", extras: [] });
    expect(
      buildPendingUserInputAnswers([singleSelectQuestion, extrasQuestion], { extras: {} }),
    ).toBeNull();
    expect(
      buildPendingUserInputAnswers([singleSelectQuestion, { ...extrasQuestion, required: true }], {
        scope,
      }),
    ).toBeNull();
  });
});
