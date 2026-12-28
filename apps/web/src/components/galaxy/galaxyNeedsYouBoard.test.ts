import { describe, expect, it } from "vite-plus/test";

import { parseNeedsYouBoardMessage } from "./galaxyNeedsYouBoard";

const NOW = 1_000_000_000;
const row = {
  task: "AB-12",
  token: "token-1",
  ask: "Which one?",
  options: ["This", "", "That"],
  consequences: ["Costs less", "", "Is faster"],
  recommendation: "This",
  steps: ["Open it", 7],
  verify: "",
  // The board's clock runs ten seconds ahead.
  deadline: NOW / 1_000 + 310,
};
const parse = (questions: unknown, now: unknown = NOW / 1_000 + 10) =>
  parseNeedsYouBoardMessage({ type: "sg-worker-questions", questions, now }, NOW);

describe("parseNeedsYouBoardMessage", () => {
  it("reads a worker's question, with its end on this computer's clock", () => {
    expect(parse([row])).toEqual({
      type: "sg-worker-questions",
      questions: [
        {
          key: "worker:token-1",
          task: "AB-12",
          token: "token-1",
          ask: "Which one?",
          options: [
            { label: "This", consequence: "Costs less" },
            { label: "That", consequence: "Is faster" },
          ],
          recommendation: "This",
          steps: ["Open it"],
          verify: null,
          closesAt: NOW + 300_000,
        },
      ],
    });
  });

  it.each([
    ["no question", { ...row, ask: " " }],
    ["no token", { ...row, token: "" }],
    ["a task that is no ticket", { ...row, task: "<img src=x>" }],
    ["no end", { ...row, deadline: "soon" }],
    ["nothing", null],
  ])("drops a row with %s", (_name, bad) => {
    expect(parse([bad, row])).toMatchObject({ questions: [{ token: "token-1" }] });
    expect(parse([bad])).toEqual({ type: "sg-worker-questions", questions: [] });
  });

  it("reads the board's other messages and leaves everything else alone", () => {
    expect(parseNeedsYouBoardMessage({ type: "sg-needs-you-support" }, NOW)).not.toBeNull();
    expect(parseNeedsYouBoardMessage({ type: "sg-needs-you-open" }, NOW)).not.toBeNull();
    expect(
      parseNeedsYouBoardMessage({ type: "sg-worker-answer-result", requestId: "r", ok: true }, NOW),
    ).toEqual({ type: "sg-worker-answer-result", requestId: "r", ok: true, error: null });
    expect(parse("all of them")).toBeNull();
    expect(
      parseNeedsYouBoardMessage({ type: "sg-worker-answer-result", ok: true }, NOW),
    ).toBeNull();
    expect(parseNeedsYouBoardMessage({ type: "sg-shell-open" }, NOW)).toBeNull();
    expect(parseNeedsYouBoardMessage("sg-needs-you-open", NOW)).toBeNull();
  });
});
