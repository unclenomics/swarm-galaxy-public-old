import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react";
import * as Schema from "effect/Schema";
import { useEffect, useRef, useState } from "react";

import { registerAdvanceToNextThread } from "../../advanceToNextThread";
import { configuredHostedAppUrl } from "../../hostedPairing";
import {
  readLocalStorageValue,
  removeLocalStorageItem,
  writeLocalStorageValue,
} from "../../hooks/useLocalStorage";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useThreadActions } from "../../hooks/useThreadActions";
import { copyThreadReference } from "../../lib/copyThreadReference";
import { registerSettleAndAdvance, registerSnoozeAndAdvance } from "../../settleAndAdvance";
import { readThreadShell } from "../../state/entities";
import { readEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import {
  threadTriagePermitted,
  useOrchestrationCommand,
} from "../../state/use-orchestration-command";
import { shouldNavigateAfterThreadPark } from "../Sidebar.logic";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  chatKeyOf,
  isReadAndFinished,
  planHiddenChatMigration,
  type GalaxyOpenPlace,
} from "./GalaxyChatList.logic";
import type { ChatListScope, ChatListThreads } from "./GalaxyChatListData";

type SnoozeChoice = { readonly snoozedUntil: string };

/** Everything a chat can have done to it from the list, with the message for when it fails. */
export function useChatListActions(input: {
  readonly list: ChatListThreads;
  readonly activeKey: string | null;
  readonly openKeys: ReadonlySet<string>;
  readonly onOpenThread: (threadRef: ScopedThreadRef, place: GalaxyOpenPlace) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const actions = useThreadActions();
  const updateMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const parkingKeys = useRef(new Set<string>());

  const report = (result: AtomCommandResult<unknown, unknown>, title: string) => {
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title,
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
            gt`An error occurred.`,
        }),
      );
    }
    return false;
  };

  /** False, with a message, when this connection may not change one of the chats. */
  const permit = (threads: ReadonlyArray<EnvironmentThreadShell>, triage = false) => {
    const permitted = threads.every((thread) =>
      triage
        ? threadTriagePermitted(thread.environmentId)
        : readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
    );
    if (!permitted) {
      toastManager.add({
        type: "error",
        title: gt`Chat action unavailable`,
        description: gt`This connection cannot change one or more of these chats.`,
      });
    }
    return permitted;
  };

  // The keys as listed now, for handlers that run after an await.
  const readActiveKey = useStableCallback(() => input.activeKey);

  /**
   * The chat that takes the place of one that is put away, picked before the list changes.
   * Null when the chat is not the active one, so nothing on screen moves.
   */
  const planNext = (threadKey: string, alsoLeaving?: ReadonlySet<string>, wrap = true) => {
    if (input.activeKey !== threadKey) return null;
    const keys = input.list.orderedThreadKeys;
    const index = keys.indexOf(input.list.activeRowKey ?? threadKey);
    const candidates =
      index === -1
        ? []
        : [...keys.slice(index + 1), ...(wrap ? keys.slice(0, index) : [])].filter(
            (key) => !input.openKeys.has(key) && !alsoLeaving?.has(key),
          );
    return () => {
      const now = new Date().toISOString();
      const next = candidates.map(parseScopedThreadKey).find((ref) => {
        const thread = ref === null ? null : readThreadShell(ref);
        return (
          thread !== null &&
          thread.settledOverride !== "settled" &&
          !effectiveSnoozed(thread, { now })
        );
      });
      if (next) input.onOpenThread(next, "here");
    };
  };

  const park = async (
    threadRef: ScopedThreadRef,
    action: "settle" | "snooze",
    run: () => Promise<AtomCommandResult<unknown, unknown>>,
    alsoLeaving?: ReadonlySet<string>,
  ) => {
    const threadKey = scopedThreadKey(threadRef);
    if (parkingKeys.current.has(threadKey)) return;
    parkingKeys.current.add(threadKey);
    const openNext = planNext(threadKey, alsoLeaving);
    const result = await run();
    parkingKeys.current.delete(threadKey);
    const parked = report(
      result,
      action === "settle" ? gt`Failed to settle chat` : gt`Failed to snooze chat`,
    );
    if (
      parked &&
      shouldNavigateAfterThreadPark({
        threadKey,
        currentThreadKey: readActiveKey(),
        action,
        now: new Date().toISOString(),
        thread: readThreadShell(threadRef),
      })
    ) {
      openNext?.();
    }
  };

  const settle = useStableCallback(
    (threadRef: ScopedThreadRef, alsoLeaving?: ReadonlySet<string>) => {
      void park(threadRef, "settle", () => actions.settleThread(threadRef), alsoLeaving);
    },
  );
  const snooze = useStableCallback(
    (threadRef: ScopedThreadRef, choice: SnoozeChoice, alsoLeaving?: ReadonlySet<string>) => {
      void park(
        threadRef,
        "snooze",
        () => actions.snoozeThread(threadRef, choice.snoozedUntil),
        alsoLeaving,
      );
    },
  );
  const settleMany = (threads: ReadonlyArray<EnvironmentThreadShell>) => {
    const leaving = threads.filter((thread) => thread.settledOverride !== "settled");
    if (leaving.length === 0 || !permit(leaving, true)) return;
    const keys = new Set(leaving.map(chatKeyOf));
    for (const thread of leaving) settle(scopeThreadRef(thread.environmentId, thread.id), keys);
  };
  const snoozeMany = (threads: ReadonlyArray<EnvironmentThreadShell>, choice: SnoozeChoice) => {
    if (!permit(threads, true)) return;
    const keys = new Set(threads.map(chatKeyOf));
    for (const thread of threads)
      snooze(scopeThreadRef(thread.environmentId, thread.id), choice, keys);
  };
  const unsettle = useStableCallback((threadRef: ScopedThreadRef) => {
    void actions
      .unsettleThread(threadRef)
      .then((result) => report(result, gt`Failed to un-settle chat`));
  });
  const wake = useStableCallback((threadRef: ScopedThreadRef) => {
    void actions
      .unsnoozeThread(threadRef)
      .then((result) => report(result, gt`Failed to wake chat`));
  });
  const pin = useStableCallback((threadRef: ScopedThreadRef) => {
    void actions.pinThread(threadRef).then((result) => report(result, gt`Failed to pin chat`));
  });
  const unpin = useStableCallback(
    (
      threadRef: ScopedThreadRef,
      confirmation?: ReturnType<typeof actions.requestThreadsUnpinConfirmation>,
    ) => {
      void actions
        .confirmAndUnpinThread(threadRef, confirmation)
        .then((result) => report(result, gt`Failed to unpin chat`));
    },
  );
  const unarchive = useStableCallback((threadRef: ScopedThreadRef) => {
    void actions
      .unarchiveThread(threadRef)
      .then((result) => report(result, gt`Failed to bring back chat`));
  });

  const readyToSettle = input.list.partition.activeThreads.filter((thread) =>
    isReadAndFinished(thread, input.list.lastVisitedAt(thread)),
  );

  // The next chat follows the order the list shows, also for the keys and buttons of an open chat.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this list's settle handler for the chat's own settle button and key
  useEffect(() => registerSettleAndAdvance(settle), [settle]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this list's snooze handler for the chat's own snooze button and key
  useEffect(() => registerSnoozeAndAdvance(snooze), [snooze]);
  const planSendAndNext = useStableCallback(
    (threadRef: ScopedThreadRef) =>
      planNext(scopedThreadKey(threadRef), undefined, false) ?? (() => {}),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this list's order for "send and go to the next chat"
  useEffect(() => registerAdvanceToNextThread(planSendAndNext), [planSendAndNext]);

  return {
    ...actions,
    report,
    permit,
    settle,
    settleMany,
    snooze,
    snoozeMany,
    unsettle,
    wake,
    pin,
    unpin,
    unarchive,
    readyToSettle,
    rename: async (threadRef: ScopedThreadRef, title: string) => {
      report(
        await updateMetadata({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, title },
        }),
        gt`Failed to rename chat`,
      );
    },
    copyLink: (thread: EnvironmentThreadShell) =>
      void copyThreadReference(
        threadChipCopyTarget(
          scopeThreadRef(thread.environmentId, thread.id),
          thread.title,
          configuredHostedAppUrl(),
          messages,
        ),
        { notifySuccess: true },
      ),
  };
}
export type ChatListActions = ReturnType<typeof useChatListActions>;

/** The title being edited. One row at a time. */
export function useChatRename(actions: Pick<ChatListActions, "rename">) {
  const gt = useGT();
  const [editing, setEditing] = useState<{
    readonly key: string;
    readonly original: string;
    readonly title: string;
  } | null>(null);
  return {
    editing,
    start: useStableCallback((threadRef: ScopedThreadRef, title: string) => {
      if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
      // A worker chat's row shows its ticket's name, and the name to edit is its own.
      const own = readThreadShell(threadRef)?.title ?? title;
      setEditing({ key: scopedThreadKey(threadRef), original: own, title: own });
    }),
    change: useStableCallback((title: string) =>
      setEditing((current) => (current === null ? null : { ...current, title })),
    ),
    cancel: useStableCallback(() => setEditing(null)),
    commit: useStableCallback((threadRef: ScopedThreadRef, title: string) => {
      const original = editing?.original;
      setEditing(null);
      const trimmed = title.trim();
      if (trimmed.length === 0) {
        toastManager.add({ type: "warning", title: gt`A chat needs a name` });
      } else if (trimmed !== original) {
        void actions.rename(threadRef, trimmed);
      }
    }),
  };
}
export type ChatRename = ReturnType<typeof useChatRename>;

const HIDDEN_CHATS_KEY = "galaxy.chat.hidden";
const HiddenChats = Schema.Array(Schema.String);
const NO_HIDDEN_CHATS: ReadonlyArray<string> = [];
const readHiddenChats = () =>
  readLocalStorageValue<ReadonlyArray<string>, ReadonlyArray<string>>(
    HIDDEN_CHATS_KEY,
    NO_HIDDEN_CHATS,
    HiddenChats,
  );

/**
 * Settles the chats that were hidden on this computer, once, with one Undo. The old list of hidden
 * chats goes away as soon as nothing in it is left to do.
 */
export function useHiddenChatMigration(input: {
  readonly scope: ChatListScope;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly settleThread: ChatListActions["settleThread"];
}) {
  const { scope } = input;
  const triedKeys = useRef(new Set<string>());
  const writable = new Set(
    scope.connectedEnvironmentIds.filter((id) => scope.configuredEnvironmentIds.has(id)),
  );
  // Settles again only when a computer connects, never for a chat that was tried before.
  const readyKey = input.threads.length === 0 ? "" : [...writable].toSorted().join("\n");
  const migrate = useStableCallback(async () => {
    const hidden = readHiddenChats();
    if (hidden.length === 0) return;
    const plan = planHiddenChatMigration({ hidden, threads: input.threads, writable });
    const settle = plan.settle.filter((ref) => !triedKeys.current.has(scopedThreadKey(ref)));
    const waiting = plan.settle.filter((ref) => triedKeys.current.has(scopedThreadKey(ref)));
    for (const ref of settle) triedKeys.current.add(scopedThreadKey(ref));
    const results = await Promise.all(settle.map((ref) => input.settleThread(ref)));
    const refused = settle.filter((_, index) => results[index]?._tag === "Failure");
    const keep = [...plan.keep, ...[...waiting, ...refused].map(scopedThreadKey)];
    if (keep.length === 0) {
      removeLocalStorageItem(HIDDEN_CHATS_KEY);
      return;
    }
    writeLocalStorageValue<ReadonlyArray<string>, ReadonlyArray<string>>(
      HIDDEN_CHATS_KEY,
      keep,
      NO_HIDDEN_CHATS,
      HiddenChats,
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hidden chats move to the server when a computer is ready to take them, and no user action marks that moment
  useEffect(() => {
    if (readyKey !== "") void migrate();
  }, [migrate, readyKey]);
}
