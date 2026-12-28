import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { hasKnownSignInPage } from "@t3tools/shared/providerSignInPages";
import * as Atom from "effect/reactivity/Atom";

import { resolvePostMessageOrigin } from "../../lib/gamepadNav";
import { randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";

/** A question a worker on a ticket asked on the board. It waits a few minutes, then is parked. */
export interface WorkerQuestion {
  readonly key: string;
  readonly task: string;
  readonly ask: string;
  readonly options: ReadonlyArray<{ readonly label: string; readonly consequence: string | null }>;
  readonly recommendation: string | null;
  readonly steps: ReadonlyArray<string>;
  /** What to check and write down. The answer then goes along as a note too. */
  readonly verify: string | null;
  /** Names this asking of the question, so an answer never reaches a later one. */
  readonly token: string;
  /** When it is parked, in this computer's epoch milliseconds. */
  readonly closesAt: number;
}

export type NeedsYouBoardMessage =
  | { readonly type: "sg-needs-you-support" }
  | { readonly type: "sg-needs-you-open" }
  | { readonly type: "sg-sign-in-open"; readonly driver: ProviderDriverKind }
  | {
      readonly type: "sg-worker-questions";
      readonly questions: ReadonlyArray<WorkerQuestion>;
    }
  | {
      readonly type: "sg-worker-answer-result";
      readonly requestId: string;
      readonly ok: boolean;
      readonly error: string | null;
    };

const TASK = /^[\w.:-]{1,80}$/;
const MAX_QUESTIONS = 50;

const text = (value: unknown, limit: number) =>
  typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, limit) : null;

const texts = (value: unknown, limit: number) =>
  Array.isArray(value) ? value.slice(0, 20).flatMap((entry) => text(entry, limit) ?? []) : [];

function parseWorkerQuestion(value: unknown, clockOffsetMs: number): WorkerQuestion[] {
  if (!value || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  const { task, token, deadline } = record;
  const ask = text(record.ask, 4_000);
  if (typeof task !== "string" || !TASK.test(task) || ask === null) return [];
  if (typeof token !== "string" || token === "" || token.length > 200) return [];
  if (typeof deadline !== "number" || !Number.isFinite(deadline)) return [];
  const consequences = Array.isArray(record.consequences) ? record.consequences : [];
  return [
    {
      key: `worker:${token}`,
      task,
      ask,
      options: (Array.isArray(record.options) ? record.options.slice(0, 20) : []).flatMap(
        (option, index) => {
          const label = text(option, 1_000);
          return label === null ? [] : [{ label, consequence: text(consequences[index], 1_000) }];
        },
      ),
      recommendation: text(record.recommendation, 1_000),
      steps: texts(record.steps, 1_000),
      verify: text(record.verify, 1_000),
      token,
      closesAt: deadline * 1_000 - clockOffsetMs,
    },
  ];
}

/** What the board says about the waiting list. The caller has checked who sent it. */
export function parseNeedsYouBoardMessage(
  data: unknown,
  nowMs: number,
): NeedsYouBoardMessage | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  switch (record.type) {
    case "sg-needs-you-support":
    case "sg-needs-you-open":
      return { type: record.type };
    case "sg-sign-in-open":
      return typeof record.driver === "string" && hasKnownSignInPage(record.driver)
        ? { type: record.type, driver: ProviderDriverKind.make(record.driver) }
        : null;
    case "sg-worker-questions": {
      if (!Array.isArray(record.questions)) return null;
      const { now } = record;
      const offset = typeof now === "number" && Number.isFinite(now) ? now * 1_000 - nowMs : 0;
      return {
        type: "sg-worker-questions",
        questions: record.questions
          .slice(0, MAX_QUESTIONS)
          .flatMap((question) => parseWorkerQuestion(question, offset)),
      };
    }
    case "sg-worker-answer-result":
      return typeof record.requestId === "string" && typeof record.ok === "boolean"
        ? {
            type: "sg-worker-answer-result",
            requestId: record.requestId,
            ok: record.ok,
            error: text(record.error, 300),
          }
        : null;
    default:
      return null;
  }
}

type BoardFrame = Pick<HTMLIFrameElement, "contentWindow" | "src" | "isConnected">;

/** Each open board, with the questions it last reported. The galaxy and the backlog can both be. */
const boards = new Map<BoardFrame, ReadonlyArray<WorkerQuestion>>();
const answers = new Map<string, (result: { ok: boolean; error: string | null }) => void>();
let shownCount = 0;

/** The questions of every open board, each once. */
export const workerQuestionsAtom = Atom.make<ReadonlyArray<WorkerQuestion>>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("galaxy-needs-you:worker-questions"),
);

function post(frame: BoardFrame, message: Readonly<Record<string, unknown>>): boolean {
  if (!frame.contentWindow) return false;
  const origin = resolvePostMessageOrigin(frame.src, window.location.href);
  // An address without an origin is a board of our own page. Never send to just anyone.
  frame.contentWindow.postMessage(message, origin === "*" ? window.location.origin : origin);
  return true;
}

function publish() {
  const byKey = new Map(
    [...boards.values()].flat().map((question) => [question.key, question] as const),
  );
  appAtomRegistry.set(workerQuestionsAtom, [...byKey.values()]);
}

/**
 * Takes a message from a board whose sender the caller has checked. Returns whether it was one of
 * the list's own. `onOpen` runs when the board's own button asks for the list, and `onSignIn` when
 * a provider's button asks for its sign-ins.
 */
export function receiveNeedsYouBoardMessage(
  data: unknown,
  frame: BoardFrame | null,
  onOpen: () => void,
  onSignIn: (driver: ProviderDriverKind) => void,
): boolean {
  const message = parseNeedsYouBoardMessage(data, Date.now());
  if (message === null || frame === null) return false;
  switch (message.type) {
    case "sg-needs-you-support":
      boards.set(frame, []);
      publish();
      // A board that does not hear this offers a way of its own to sign in.
      post(frame, { type: "sg-sign-in-support" });
      post(frame, { type: "sg-needs-you-count", count: shownCount });
      break;
    case "sg-needs-you-open":
      onOpen();
      break;
    case "sg-sign-in-open":
      onSignIn(message.driver);
      break;
    case "sg-worker-questions":
      boards.set(frame, message.questions);
      publish();
      break;
    case "sg-worker-answer-result":
      answers.get(message.requestId)?.(message);
      break;
  }
  return true;
}

/** Shows the count on every open board. */
export function showNeedsYouCountOnBoards(count: number): void {
  shownCount = count;
  for (const frame of boards.keys()) {
    if (frame.isConnected) post(frame, { type: "sg-needs-you-count", count });
    else boards.delete(frame);
  }
}

/** Forgets the boards once their page is gone, so the count holds nothing nobody can answer. */
export function forgetNeedsYouBoards(): void {
  boards.clear();
  publish();
}

const ANSWER_TIMEOUT_MS = 20_000;

/**
 * Hands an answer to the board the question came from, which saves it the way its own window does.
 * Resolves once the board says it is saved, or with an error to show.
 */
export function answerWorkerQuestion(
  question: WorkerQuestion,
  reply: { readonly answer: string; readonly note: string },
): Promise<{ readonly ok: boolean; readonly error: string | null }> {
  const frame = [...boards].find(
    ([candidate, questions]) =>
      candidate.isConnected && questions.some((entry) => entry.token === question.token),
  )?.[0];
  const requestId = randomUUID();
  return new Promise((resolve) => {
    const finish = (result: { ok: boolean; error: string | null }) => {
      clearTimeout(timer);
      answers.delete(requestId);
      if (result.ok) {
        for (const [candidate, questions] of boards) {
          boards.set(
            candidate,
            questions.filter((entry) => entry.token !== question.token),
          );
        }
        publish();
      }
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, error: null }), ANSWER_TIMEOUT_MS);
    answers.set(requestId, finish);
    const sent =
      frame !== undefined &&
      post(frame, {
        type: "sg-worker-answer",
        requestId,
        task: question.task,
        token: question.token,
        answer: reply.answer,
        note: reply.note,
      });
    if (!sent) finish({ ok: false, error: null });
  });
}
