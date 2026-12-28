import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderAuthState } from "@t3tools/contracts/providerSetup";
import { isProviderSignInPage, loopbackSignIn } from "@t3tools/shared/providerSignInPages";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { getMessages, type Msg, msg } from "gt-react";

import { ensureLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { readProviderAuthCallbackMode } from "../settings/providerSignInRouting";
import { localTime, openNeedsYou, providerSignInsAtom, useNeedsYouList } from "./needsYouState";

/** One provider on one computer, which signs in on its own. */
export interface SignInTarget {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly driver: string;
}

/** What the page shows that has to be pasted, and which of the computer's questions it answers. */
interface SignInPaste {
  readonly kind: "code" | "url";
  readonly field: { readonly interactionId: string; readonly name: string } | null;
}

/** Where a sign-in is. Its link and code live here alone, and go when it ends. */
export type SignInRun =
  | { readonly step: "queued" | "starting" | "checking" | "done" }
  | {
      readonly step: "approve";
      readonly url: string;
      readonly code: string | null;
      readonly paste: SignInPaste | null;
      readonly opened: boolean;
      /** In this computer's epoch milliseconds. */
      readonly expiresAt: number | null;
      readonly error: Msg | string | null;
    }
  | { readonly step: "failed"; readonly error: Msg | string };

/** `uncaught`: this computer could not take the page's answer, so the user has to bring it. */
type SignInEnd = "done" | "stopped" | "uncaught" | { readonly error: Msg | string };

const FAILED = msg("Could not sign in. Try again.");
const OTHER_SITE = msg("The link does not lead to the service's own page, so it was not opened.");
const NEEDS_SETTINGS = msg("This sign-in needs more answers. Finish it in the settings.");
/** The computer gives up after five minutes. Past this it is gone, and will not say so. */
const GIVE_UP_MS = 6 * 60_000;
/** The computer says that it is signed in within this time, and then the card goes. */
const DONE_MS = 15_000;
const QUIET = { reportFailure: false, reportDefect: false } as const;

export const signInRunsAtom = Atom.make<ReadonlyMap<string, SignInRun>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("galaxy-needs-you:sign-in-runs"),
);

const running = new Map<string, { readonly abort: AbortController; flowId: string | null }>();
let queue: AbortController | null = null;

const readRun = (key: string) => appAtomRegistry.get(signInRunsAtom).get(key);

function show(key: string, run: SignInRun | null) {
  const runs = new Map(appAtomRegistry.get(signInRunsAtom));
  if (run === null) runs.delete(key);
  else runs.set(key, run);
  appAtomRegistry.set(signInRunsAtom, runs);
}

const send = <W, A, E>(command: AtomCommand<W, A, E>, input: W) =>
  runAtomCommand(appAtomRegistry, command, input, QUIET);

async function failureText(result: Parameters<typeof squashAtomCommandFailure>[0]) {
  const failure = squashAtomCommandFailure(result);
  return thrownErrorMessage(failure, await getMessages()) ?? FAILED;
}

/** What the user does next, or why it cannot be done here. */
function readApproval(
  { driver }: SignInTarget,
  state: ProviderAuthState,
): { url: string; code: string | null; paste: SignInPaste | null } | { error: string } | null {
  const { interaction } = state;
  const url =
    interaction?.type === "browser" || interaction?.type === "deviceCode"
      ? interaction.url
      : state.authorizationUrl;
  if (!url) return interaction ? { error: NEEDS_SETTINGS } : null;
  if (!isProviderSignInPage(driver, url)) return { error: OTHER_SITE };
  switch (interaction?.type) {
    case "browser":
      return interaction.requiresConsent
        ? { error: NEEDS_SETTINGS }
        : {
            url,
            code: null,
            paste: interaction.acceptsCallback
              ? { kind: interaction.callbackKind ?? "url", field: null }
              : null,
          };
    case "deviceCode":
      return { url, code: interaction.userCode, paste: null };
    case "credentials": {
      const [field, ...more] = interaction.fields;
      return field === undefined || more.length > 0
        ? { error: NEEDS_SETTINGS }
        : {
            url,
            code: null,
            paste: { kind: "code", field: { interactionId: interaction.id, name: field.name } },
          };
    }
    default:
      return { error: NEEDS_SETTINGS };
  }
}

/** Whether the page shows the code already, so the user only compares it. */
export const pageHoldsCode = (url: string, code: string) => url.includes(encodeURIComponent(code));

async function openPage(key: string): Promise<void> {
  const run = readRun(key);
  if (run?.step !== "approve") return;
  const opened = await ensureLocalApi()
    .shell.openExternal(run.url)
    .then(
      () => true,
      // A browser only opens a page right after a press, so the card's button does it instead.
      () => false,
    );
  const now = readRun(key);
  if (opened && now?.step === "approve" && now.url === run.url) show(key, { ...now, opened });
}

/** One go at it. With `catches`, this computer takes the page's answer and passes it on. */
async function attempt(
  target: SignInTarget,
  catches: boolean,
  signal: AbortSignal,
): Promise<SignInEnd> {
  const { key, environmentId, instanceId } = target;
  show(key, { step: "starting" });
  const started = await send(serverEnvironment.startProviderAuth, {
    environmentId,
    input: {
      instanceId,
      callbackMode: readProviderAuthCallbackMode(environmentId),
      ...(catches ? { catchesCallback: true } : {}),
    },
  });
  if (started._tag === "Failure") return { error: await failureText(started) };
  const { flowId } = started.value;
  if (flowId === null) return { error: started.value.message ?? FAILED };
  const active = running.get(key);
  if (active) active.flowId = flowId;

  const desktop = window.desktopBridge;
  let shownUrl: string | null = null;
  let caught: string | null = null;
  const { promise, resolve } = Promise.withResolvers<SignInEnd>();
  let ended = false;
  const end = (how: SignInEnd) => {
    if (ended) return;
    ended = true;
    resolve(how);
  };

  const takeAnswer = async (url: string, expiresAt: number | null) => {
    try {
      caught = url;
      const callbackUrl = await desktop!.receiveProviderAuthCallback(url);
      caught = null;
      if (ended) return;
      const passed = await send(serverEnvironment.completeProviderAuth, {
        environmentId,
        input: { instanceId, flowId, callbackUrl },
      });
      if (passed._tag === "Failure") end("uncaught");
    } catch {
      caught = null;
      // At its end the computer says so itself, and nobody asked for another page then.
      if (expiresAt === null || expiresAt - Date.now() > 60_000) end("uncaught");
    }
  };

  const onState = (state: ProviderAuthState) => {
    if (ended || (state.flowId !== flowId && state.phase !== "idle")) return;
    switch (state.phase) {
      case "waiting": {
        const next = readApproval(target, state);
        if (next === null || ("url" in next && next.url === shownUrl)) return;
        if ("error" in next) return end(next);
        shownUrl = next.url;
        const expiresAt =
          state.expiresAt === null ? null : localTime(environmentId, Date.parse(state.expiresAt));
        const catching = catches && desktop !== undefined && loopbackSignIn(next.url) !== undefined;
        show(key, {
          step: "approve",
          ...next,
          paste: catching ? null : next.paste,
          opened: catching,
          expiresAt,
          error: null,
        });
        if (catching) void takeAnswer(next.url, expiresAt);
        // A code that has to be typed there would be covered by the page.
        else if (next.code === null || pageHoldsCode(next.url, next.code)) void openPage(key);
        return;
      }
      case "verifying":
        return show(key, { step: "checking" });
      case "succeeded":
        return end("done");
      case "failed":
        return end({ error: state.message ?? FAILED });
      case "cancelled":
        return end("stopped");
      case "idle":
        // The program on that computer started anew, and forgot this sign-in.
        return end({ error: FAILED });
      case "starting":
    }
  };

  const unsubscribe = appAtomRegistry.subscribe(
    serverEnvironment.providerAuthState({ environmentId, input: { instanceId } }),
    (result) => {
      const state = Option.getOrNull(AsyncResult.value(result));
      if (state !== null) onState(state);
    },
    { immediate: true },
  );
  const timer = setTimeout(() => end({ error: FAILED }), GIVE_UP_MS);
  const onAbort = () => end("stopped");
  signal.addEventListener("abort", onAbort);
  if (signal.aborted) onAbort();

  const how = await promise;
  clearTimeout(timer);
  signal.removeEventListener("abort", onAbort);
  unsubscribe();
  if (caught !== null) void desktop?.cancelProviderAuthCallback(caught).catch(() => undefined);
  // One that is over must not keep its page open for an answer.
  if (how !== "done") {
    await send(serverEnvironment.cancelProviderAuth, {
      environmentId,
      input: { instanceId, flowId },
    });
  }
  return how;
}

/** Signs one in with a fresh link, and resolves once that ended. */
export async function signIn(target: SignInTarget): Promise<void> {
  const { key, environmentId } = target;
  if (running.has(key)) return;
  const abort = new AbortController();
  running.set(key, { abort, flowId: null });
  // The desktop app can listen where the page sends its answer. A web page cannot.
  const catches =
    window.desktopBridge !== undefined && readProviderAuthCallbackMode(environmentId) === "client";
  let how: SignInEnd;
  try {
    how = await attempt(target, catches, abort.signal);
    if (how === "uncaught") how = await attempt(target, false, abort.signal);
  } catch {
    how = { error: FAILED };
  }
  running.delete(key);
  if (how === "done") {
    const done: SignInRun = { step: "done" };
    show(key, done);
    setTimeout(() => {
      if (readRun(key) === done) show(key, null);
    }, DONE_MS);
  } else {
    show(key, typeof how === "string" ? null : { step: "failed", error: how.error });
  }
}

/** Signs all of them in, one after another, so there is one page to approve at a time. */
export async function signInAll(targets: ReadonlyArray<SignInTarget>): Promise<void> {
  if (queue !== null) return;
  const current = new AbortController();
  queue = current;
  const waiting = targets.filter(({ key }) => !running.has(key));
  for (const { key } of waiting) show(key, { step: "queued" });
  for (const target of waiting) {
    // One that was skipped, or started from its own button, left the queue.
    if (current.signal.aborted || readRun(target.key)?.step !== "queued") continue;
    await signIn(target);
  }
  queue = null;
}

/** Stops the one that runs too: its page may be the wrong one. */
export function stopSignInAll(): void {
  queue?.abort();
  for (const [key, run] of appAtomRegistry.get(signInRunsAtom)) {
    if (run.step !== "done" && run.step !== "failed") stopSignIn(key);
  }
}

export function stopSignIn(key: string): void {
  const active = running.get(key);
  if (active) active.abort.abort();
  else show(key, null);
}

export const openSignInPage = openPage;

/** Hands over what the page showed. It is sent once and not kept. */
export async function pasteSignIn(target: SignInTarget, pasted: string): Promise<void> {
  const { key, environmentId, instanceId } = target;
  const run = readRun(key);
  const flowId = running.get(key)?.flowId;
  const text = pasted.trim();
  if (run?.step !== "approve" || run.paste === null || !flowId || text === "") return;
  const { field } = run.paste;
  const result = await (field === null
    ? send(serverEnvironment.completeProviderAuth, {
        environmentId,
        input: { instanceId, flowId, callbackUrl: text },
      })
    : send(serverEnvironment.respondProviderAuth, {
        environmentId,
        input: {
          instanceId,
          flowId,
          interactionId: field.interactionId,
          response: { type: "credentials", values: { [field.name]: text } },
        },
      }));
  if (result._tag !== "Failure") return;
  const error = await failureText(result);
  const now = readRun(key);
  if (now?.step === "approve") show(key, { ...now, error });
}

/**
 * Shows every computer that has this provider, asked for on the board. If just one is signed out,
 * its page opens right away.
 */
export function askForSignIns(driver: ProviderDriverKind): void {
  openNeedsYou();
  useNeedsYouList.setState({ asked: driver });
  const waiting = appAtomRegistry
    .get(providerSignInsAtom)
    .filter((card) => card.driver === driver && card.reason !== "asked");
  if (waiting.length === 1) void signIn(waiting[0]!);
}
