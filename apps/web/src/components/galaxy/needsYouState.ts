import { toServerClock } from "@t3tools/client-runtime/clock";
import { providerNames } from "@t3tools/client-runtime/provider-sign-in";
import { threadKey, parseThreadKey } from "@t3tools/client-runtime/state/entities";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import type { AcpRegistryUrlAuthAction } from "@t3tools/contracts/acpRegistry";
import {
  type AuthPairingLink,
  AuthAccessWriteScope,
  AuthProvidersManageScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type WorkflowQuestion, workflowQuestionKey } from "@t3tools/contracts/workflow";
import { hasKnownSignInPage } from "@t3tools/shared/providerSignInPages";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type { RelayHostRequest } from "@t3tools/contracts/relay";
import { create } from "zustand";

import { pendingHostRequestsAtom } from "../../cloud/managedRelayState";
import {
  readRelayClientInstallDialogState,
  subscribeRelayClientInstallDialog,
} from "../../cloud/relayClientInstallDialog";
import {
  readLocalStorageValue,
  subscribeLocalStorageKey,
  writeLocalStorageValue,
} from "../../hooks/useLocalStorage";
import { formatProviderDriverKindLabel } from "../../providerModels";
import { authEnvironment } from "../../state/auth";
import { environmentPresentations, environmentSummaries } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentSession, sessionHasScope } from "../../state/session";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import {
  readWorktreeLayoutApprovalState,
  watchWorktreeLayoutApproval,
} from "../../worktreeLayoutApproval";
import { readPromptQueue, subscribePromptQueue } from "../desktop/SshPasswordPromptDialog";
import { type WorkerQuestion, workerQuestionsAtom } from "./galaxyNeedsYouBoard";
import { type NeedsYouChat, needsYouChats, type NeedsYouOrder } from "./needsYou.logic";

/** A provider on a computer that has to be signed in there, or can be. */
export interface ProviderSignInCard extends NeedsYouOrder {
  readonly type: "provider-sign-in";
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly provider: string;
  /** `asked`: it works, and shows because the user asked for this provider on the board. */
  readonly reason: "signed-out" | "ends-soon" | "asked";
  /** When its sign-in ends however much it is used, or null where the provider does not say. */
  readonly endsAt: number | null;
}

/** Everything that waits for the user besides the chats. Each is one card, and counts once. */
export type NeedsYouOther = NeedsYouOrder &
  (
    | ProviderSignInCard
    | { readonly type: "worker-question"; readonly question: WorkerQuestion }
    | {
        readonly type: "workflow-question";
        readonly environmentId: EnvironmentId;
        readonly question: WorkflowQuestion;
      }
    | {
        readonly type: "agent-sign-in";
        readonly environmentId: EnvironmentId;
        readonly instanceId: ProviderInstanceId;
        readonly agent: string;
        readonly action: AcpRegistryUrlAuthAction;
      }
    | {
        readonly type: "device";
        readonly environmentId: EnvironmentId;
        readonly environmentLabel: string;
        readonly id: string;
        readonly request: NonNullable<AuthPairingLink["connectDeviceRequest"]>;
      }
    | {
        readonly type: "host-request";
        readonly accountId: string;
        readonly request: RelayHostRequest;
      }
    /** These open a window of their own over the whole app, where they are answered. */
    | { readonly type: "computer"; readonly name: string }
    | { readonly type: "ssh-password"; readonly target: string }
    | { readonly type: "worktree-commands"; readonly project: string }
    | { readonly type: "relay-install"; readonly version: string }
  );

export type NeedsYouEntry =
  | (NeedsYouOrder & { readonly type: "chat"; readonly chat: NeedsYouChat })
  | NeedsYouOther;

const MAX_TIMER_MS = 2_147_483_647;

/** Reads a store that lives outside the registry. */
const storeAtom = <A>(
  label: string,
  subscribe: (listener: () => void) => () => void,
  read: () => A,
) =>
  Atom.make((get): A => {
    get.addFinalizer(subscribe(() => get.setSelf(read())));
    return read();
  }).pipe(Atom.withLabel(`galaxy-needs-you:${label}`));

const sshPromptsAtom = storeAtom("ssh-prompts", subscribePromptQueue, readPromptQueue);
const worktreeApprovalAtom = storeAtom(
  "worktree-approval",
  watchWorktreeLayoutApproval,
  readWorktreeLayoutApprovalState,
);
const relayInstallAtom = storeAtom(
  "relay-install",
  subscribeRelayClientInstallDialog,
  readRelayClientInstallDialogState,
);

/** The two reasons the chat list only hints at, read from the chat while the hint stands. */
const heldAtom = Atom.family((key: string) =>
  Atom.make((get) => get(environmentThreadDetails.queueWorkflowAtom(parseThreadKey(key)))?.isHeld),
);
const stopIgnoredAtom = Atom.family((key: string) =>
  Atom.make(
    (get) =>
      get(environmentThreadDetails.runStopAtom(parseThreadKey(key)))?.state === "unresponsive",
  ),
);

export const needsYouChatsAtom = Atom.make((get): ReadonlyArray<NeedsYouChat> => {
  const nowMs = Date.now();
  const threads = get(environmentThreadShells.quietThreadShellsAtom);
  // A snooze ends by the clock alone.
  const wakesAt = threads
    .map((thread) => Date.parse(thread.snoozedUntil ?? ""))
    .filter((at) => at > nowMs);
  if (wakesAt.length > 0) {
    const timer = setTimeout(
      () => get.refreshSelf(),
      Math.min(Math.min(...wakesAt) - nowMs + 50, MAX_TIMER_MS),
    );
    get.addFinalizer(() => clearTimeout(timer));
  }
  const next = needsYouChats({
    threads,
    delegatedUnderParent: get(environmentThreadShells.delegatedUnderParentAtom),
    nowMs,
    confirmed: (ref, hint) =>
      get((hint === "held" ? heldAtom : stopIgnoredAtom)(threadKey(ref))) === true,
  });
  const previous = Option.getOrNull(get.self<ReadonlyArray<NeedsYouChat>>());
  return previous !== null && JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
}).pipe(Atom.withLabel("galaxy-needs-you:chats"));

const workflowQuestionsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ReadonlyArray<WorkflowQuestion> => {
    const enabled =
      get(environmentPresentations.serverConfigsAtom).get(environmentId)?.settings
        .workflowsEnabled === true;
    if (!enabled) return [];
    const live = get(serverEnvironment.workflowsLive({ environmentId, input: {} }));
    return Option.getOrNull(AsyncResult.value(live))?.questions ?? [];
  }).pipe(Atom.withLabel(`galaxy-needs-you:workflow-questions:${environmentId}`)),
);

/** A device or a computer that asks to be let in, for those who may answer it. */
const accessRequestsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ReadonlyArray<AuthPairingLink> => {
    const session = get(environmentSession.sessionStateAtom(environmentId));
    if (!sessionHasScope(session, AuthAccessWriteScope)) return [];
    const access = Option.getOrNull(
      AsyncResult.value(get(authEnvironment.accessChanges({ environmentId, input: null }))),
    );
    return access?.type === "snapshot"
      ? access.payload.pairingLinks.filter(
          (link) => link.peerLinkRequest !== undefined || link.connectDeviceRequest !== undefined,
        )
      : [];
  }).pipe(Atom.withLabel(`galaxy-needs-you:access:${environmentId}`)),
);

/** The server's time on this computer's clock. */
export const localTime = (environmentId: EnvironmentId, serverMs: number) =>
  serverMs - toServerClock(environmentId, 0);

const DAY_MS = 24 * 60 * 60_000;
/** One click renews it, so a warning weeks ahead would only be in the way. */
const ENDS_SOON_MS = 7 * DAY_MS;

const PUT_OFF_KEY = "t3code:needs-you:sign-ins-put-off";
const PutOff = Schema.Record(Schema.String, Schema.Number);
const readPutOff = () => readLocalStorageValue(PUT_OFF_KEY, {}, PutOff);
const putOffAtom = storeAtom(
  "sign-ins-put-off",
  (listener) => subscribeLocalStorageKey(PUT_OFF_KEY, listener),
  readPutOff,
);

/** Takes a sign-in off the list for a day. */
export function putOffSignIn(key: string): void {
  const now = Date.now();
  const waiting = Object.entries(readPutOff()).filter(([, until]) => until > now);
  writeLocalStorageValue(
    PUT_OFF_KEY,
    { ...Object.fromEntries(waiting), [key]: now + DAY_MS },
    {},
    PutOff,
  );
}

const askedProviderAtom = storeAtom(
  "asked-provider",
  (listener) => useNeedsYouList.subscribe(listener),
  () => useNeedsYouList.getState().asked,
);

export const providerSignInsAtom = Atom.make((get): ReadonlyArray<ProviderSignInCard> => {
  const nowMs = Date.now();
  const asked = get(askedProviderAtom);
  const putOff = get(putOffAtom);
  const presentations = get(environmentPresentations.presentationsAtom);
  const cards: ProviderSignInCard[] = [];
  const changesAt: number[] = [];
  for (const environmentId of get(environmentSummaries.connectedEnvironmentIdsAtom)) {
    const session = get(environmentSession.sessionStateAtom(environmentId));
    if (!sessionHasScope(session, AuthProvidersManageScope)) continue;
    for (const provider of get(serverEnvironment.providersValueAtom(environmentId)) ?? []) {
      const { auth, driver, instanceId } = provider;
      if (
        !provider.enabled ||
        !provider.installed ||
        provider.setup?.canAuthenticate !== true ||
        !hasKnownSignInPage(driver)
      ) {
        continue;
      }
      // One service after the other, so its page is still signed in for the next computer.
      const key = `sign-in:${driver}:${environmentId}:${instanceId}`;
      const endsAt =
        auth.signInEndsAt === undefined
          ? null
          : localTime(environmentId, Date.parse(auth.signInEndsAt));
      const signedOut = auth.status === "unauthenticated";
      const endsSoon = !signedOut && endsAt !== null && endsAt - ENDS_SOON_MS <= nowMs;
      if (asked !== driver) {
        const later = Math.max(putOff[key] ?? 0, signedOut ? 0 : (endsAt ?? 0) - ENDS_SOON_MS);
        if (later > nowMs) changesAt.push(later);
        if (later > nowMs || !(signedOut || endsSoon)) continue;
      }
      cards.push({
        type: "provider-sign-in",
        key,
        closesAt: null,
        // What was asked for comes first.
        since: asked === driver ? -1 : 0,
        environmentId,
        environmentLabel: presentations.get(environmentId)?.entry.target.label ?? "",
        instanceId,
        driver,
        provider: providerNames(provider).name,
        reason: signedOut ? "signed-out" : endsSoon ? "ends-soon" : "asked",
        endsAt,
      });
    }
  }
  if (changesAt.length > 0) {
    const timer = setTimeout(
      () => get.refreshSelf(),
      Math.min(Math.min(...changesAt) - nowMs + 50, MAX_TIMER_MS),
    );
    get.addFinalizer(() => clearTimeout(timer));
  }
  return cards;
}).pipe(Atom.withLabel("galaxy-needs-you:provider-sign-ins"));

export const needsYouOthersAtom = Atom.make((get): ReadonlyArray<NeedsYouOther> => {
  const nowMs = Date.now();
  const entries: NeedsYouOther[] = [];
  for (const question of get(workerQuestionsAtom)) {
    entries.push({
      type: "worker-question",
      key: question.key,
      closesAt: question.closesAt,
      since: 0,
      question,
    });
  }
  entries.push(...get(providerSignInsAtom));
  const presentations = get(environmentPresentations.presentationsAtom);
  for (const environmentId of get(environmentSummaries.connectedEnvironmentIdsAtom)) {
    for (const provider of get(serverEnvironment.providersValueAtom(environmentId)) ?? []) {
      const { action } = provider.auth;
      if (action === undefined) continue;
      entries.push({
        type: "agent-sign-in",
        key: `agent:${environmentId}:${provider.instanceId}:${action.elicitationId}`,
        closesAt:
          action.expiresAt === undefined
            ? null
            : localTime(environmentId, Date.parse(action.expiresAt)),
        since: 0,
        environmentId,
        instanceId: provider.instanceId,
        agent: provider.displayName?.trim() || formatProviderDriverKindLabel(provider.driver),
        action,
      });
    }
    for (const question of get(workflowQuestionsAtom(environmentId))) {
      entries.push({
        type: "workflow-question",
        // A run can ask under the same name again, and that is another question.
        key: `workflow:${environmentId}:${workflowQuestionKey(question)}:${question.askedAt}`,
        closesAt: null,
        since: Date.parse(question.askedAt),
        environmentId,
        question,
      });
    }
    for (const link of get(accessRequestsAtom(environmentId))) {
      const card = {
        key: `access:${environmentId}:${link.id}`,
        closesAt: localTime(environmentId, DateTime.toEpochMillis(link.expiresAt)),
        since: DateTime.toEpochMillis(link.createdAt),
      };
      if (link.peerLinkRequest) {
        entries.push({ ...card, type: "computer", name: link.peerLinkRequest.name });
      } else if (link.connectDeviceRequest) {
        entries.push({
          ...card,
          type: "device",
          environmentId,
          environmentLabel: presentations.get(environmentId)?.entry.target.label ?? "",
          id: link.id,
          request: link.connectDeviceRequest,
        });
      }
    }
  }
  for (const { accountId, request } of get(pendingHostRequestsAtom)) {
    entries.push({
      type: "host-request",
      key: `host:${request.requestId}`,
      closesAt: Date.parse(request.expiresAt),
      since: Date.parse(request.createdAt),
      accountId,
      request,
    });
  }
  for (const prompt of get(sshPromptsAtom)) {
    entries.push({
      type: "ssh-password",
      key: `ssh:${prompt.requestId}`,
      closesAt: Date.parse(prompt.expiresAt),
      since: 0,
      target: prompt.username ? `${prompt.username}@${prompt.destination}` : prompt.destination,
    });
  }
  const worktree = get(worktreeApprovalAtom);
  if (worktree.open && worktree.request !== null) {
    entries.push({
      type: "worktree-commands",
      key: `worktree:${worktree.request.id}`,
      closesAt: null,
      since: 0,
      project: worktree.request.projectTitle,
    });
  }
  const install = get(relayInstallAtom);
  if (install.status === "confirming") {
    entries.push({
      type: "relay-install",
      key: `relay:${install.version}`,
      closesAt: null,
      since: 0,
      version: install.version,
    });
  }
  // A request that closed says nothing when it does, so the clock takes it off.
  const open = entries.filter((entry) => entry.closesAt === null || entry.closesAt > nowMs);
  const closings = open.flatMap((entry) => entry.closesAt ?? []);
  if (closings.length > 0) {
    const timer = setTimeout(
      () => get.refreshSelf(),
      Math.min(Math.min(...closings) - nowMs + 50, MAX_TIMER_MS),
    );
    get.addFinalizer(() => clearTimeout(timer));
  }
  return open;
}).pipe(Atom.withLabel("galaxy-needs-you:others"));

/** A sign-in that works is on the list for the asking, and does not wait. */
export const isWaiting = (entry: NeedsYouEntry) =>
  entry.type !== "provider-sign-in" || entry.reason !== "asked";

/** The one count: on the board, in Chat and on the taskbar. */
export const needsYouCountAtom = Atom.make(
  (get) => get(needsYouChatsAtom).length + get(needsYouOthersAtom).filter(isWaiting).length,
).pipe(Atom.withLabel("galaxy-needs-you:count"));

/** When the chat's private form closes. The chat list does not know it, so the chat is read. */
const selectClosesAt = (structure: ThreadStructure | null): number | null => {
  let closesAt: number | null = null;
  for (const item of structure?.turnItems ?? []) {
    if (item.type !== "secret_request" || item.secretStatus !== "pending") continue;
    const at = Date.parse(item.expiresAt ?? "");
    if (!Number.isNaN(at)) closesAt = Math.min(at, closesAt ?? at);
  }
  return closesAt;
};

/** Every card of the open list. Reading it loads the chats that wait, and no others. */
export const needsYouEntriesAtom = Atom.make((get): ReadonlyArray<NeedsYouEntry> => [
  ...get(needsYouChatsAtom).map((chat) => {
    const closesAt = chat.reasons.includes("request")
      ? get(environmentThreadDetails.structureValueAtom(chat.ref, selectClosesAt))
      : null;
    return {
      type: "chat" as const,
      key: chat.key,
      closesAt: closesAt === null ? null : localTime(chat.ref.environmentId, closesAt),
      since: chat.since,
      chat,
    };
  }),
  ...get(needsYouOthersAtom),
]).pipe(Atom.withLabel("galaxy-needs-you:entries"));

/**
 * Which window shows the list: the page with the board, the chats in a window of their own, or one
 * of the other Chat windows, by its id.
 */
export type NeedsYouPlace = "page" | "window" | `window:${string}`;

interface NeedsYouListState {
  readonly open: boolean;
  readonly place: NeedsYouPlace;
  /** The provider whose sign-ins the user asked for on the board, until the list closes. */
  readonly asked: ProviderDriverKind | null;
  readonly setOpen: (open: boolean, place?: NeedsYouPlace) => void;
}

/** Whether the list is open. Notifications and the board open it from outside the page. */
export const useNeedsYouList = create<NeedsYouListState>((set) => ({
  open: false,
  place: "page",
  asked: null,
  setOpen: (open, place = "page") => set({ open, place, ...(open ? {} : { asked: null }) }),
}));

/** A window that can show the list. */
interface NeedsYouWindow {
  /** Whether something is typed in the list there. Only that there is something, never what. */
  readonly holdsText: () => boolean;
  readonly bringForward: () => void;
}
const windows = new Map<NeedsYouPlace, NeedsYouWindow>();

export function mountNeedsYouWindow(place: NeedsYouPlace, mounted: NeedsYouWindow): () => void {
  windows.set(place, mounted);
  return () => {
    if (windows.get(place) !== mounted) return;
    windows.delete(place);
    // A list that went with its window does not come back with the next one.
    const list = useNeedsYouList.getState();
    if (place !== "page" && list.place === place) list.setOpen(false);
  };
}

/**
 * Opens the list from anywhere: its button, its key, the board, a notification. The list is in one
 * window at a time, and moving it clears what is typed in it. So a list that holds something stays
 * where it is, and its window comes to the front instead: `elsewhere`.
 */
export function openNeedsYou(place: NeedsYouPlace = "page"): "here" | "elsewhere" {
  const list = useNeedsYouList.getState();
  const shown = list.open && list.place !== place ? windows.get(list.place) : undefined;
  if (shown?.holdsText()) {
    shown.bringForward();
    return "elsewhere";
  }
  list.setOpen(true, place);
  return "here";
}
