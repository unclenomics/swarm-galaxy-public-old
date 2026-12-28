import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  threadRuntimeCanArchive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { threadCanStartHandoff } from "@t3tools/client-runtime/state/peerLinks";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { canSnooze } from "@t3tools/client-runtime/state/thread-settled";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ContextMenuItem, ContextMenuSource } from "@t3tools/contracts/ipc";
import { useRouter } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";

import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useClientSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { canTurnThreadIntoProject } from "../../hooks/useThreadActions";
import { shortcutLabelForCommand } from "../../keybindings";
import { discardComposerDraft } from "../../lib/discardComposerDraft";
import { readLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { getSidebarProjectSettingsKey } from "../../sidebarProjectGrouping";
import {
  readEnvironmentSupportsAutoSettleOptOut,
  readEnvironmentThreadGroupsEnabled,
} from "../../state/entities";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { openThreadHandoffDialog, readCanMoveThreads } from "../../state/threadHandoff";
import { threadEnvironment } from "../../state/threads";
import { canMoveThreadWorkspace, openThreadWorkspaceDialog } from "../../state/threadWorkspace";
import {
  threadTriagePermitted,
  useOrchestrationCommand,
} from "../../state/use-orchestration-command";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { canShareWithGuestAtom } from "../chat/guestShareAvailability";
import { openGuestShareDialog } from "../chat/guestShareDialogState";
import { requestCustomSnooze } from "../customSnoozeDialogStore";
import {
  buildBulkTitleRegenerationContextMenuItem,
  buildBulkUnpinContextMenuItem,
} from "../Sidebar.logic";
import { pickSnoozePreset, resolveSnoozePresets, type SnoozePreset } from "../Sidebar.snooze";
import {
  buildDraftActionMenuItems,
  buildGroupMenuItems,
  buildSidebarThreadMenuItems,
  canMarkLatestRunUnread,
  isThreadTriageAction,
  joinMenuGroups,
  threadActionRequiresOperate,
} from "../threadActionMenu.logic";
import {
  joinableGroups,
  openThreadGroupDialog,
  ungrouped,
  useSetThreadGroups,
} from "../ThreadGroupDialog";
import { titleRegenerationToast } from "../threadTitleRegenerationToast";
import { toastManager } from "../ui/toast";
import { chatKeyOf, type GalaxyOpenPlace } from "./GalaxyChatList.logic";
import type { ChatListActions, ChatRename } from "./GalaxyChatListActions";
import type { ArchivedChats, ChatListScope, ChatListThreads } from "./GalaxyChatListData";

type Point = { readonly x: number; readonly y: number };
const refOf = (thread: EnvironmentThreadShell) => scopeThreadRef(thread.environmentId, thread.id);

/** The right-click menus of the list: one chat, several picked chats, or a draft. */
export function useChatListMenus(input: {
  readonly list: ChatListThreads;
  readonly archived: ArchivedChats;
  readonly scope: ChatListScope;
  readonly actions: ChatListActions;
  readonly rename: ChatRename;
  /** The places a chat can open in. Without panes a chat only opens here. */
  readonly places: ReadonlyArray<GalaxyOpenPlace>;
  readonly onOpenThread: (threadRef: ScopedThreadRef, place: GalaxyOpenPlace) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const router = useRouter();
  const { list, archived, scope, actions, rename } = input;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const confirmArchive = useClientSettings((settings) => settings.confirmThreadArchive);
  const setThreadGroups = useSetThreadGroups();
  const regenerateTitle = useOrchestrationCommand(threadEnvironment.regenerateTitle, {
    reportFailure: false,
  });
  const { copyToClipboard } = useCopyToClipboard<null>({
    onError: () => toastManager.add({ type: "error", title: gt`Failed to copy` }),
  });

  const snoozePresets = (thread: EnvironmentThreadShell) =>
    resolveSnoozePresets(new Date(), timestampFormat, thread.environmentId, messages);
  const pickSnooze = async (
    clicked: string,
    presets: ReadonlyArray<SnoozePreset>,
    thread: EnvironmentThreadShell,
  ) =>
    clicked === "snooze:custom"
      ? requestCustomSnooze()
      : pickSnoozePreset(
          presets,
          clicked.slice("snooze:".length),
          timestampFormat,
          thread.environmentId,
          messages,
        );
  const regenerate = async (threads: ReadonlyArray<EnvironmentThreadShell>) => {
    const toast = titleRegenerationToast(
      await Promise.all(
        threads.map((thread) =>
          regenerateTitle({
            environmentId: thread.environmentId,
            input: { threadId: thread.id },
          }),
        ),
      ),
      messages,
    );
    if (toast) toastManager.add(toast);
  };
  const show = async <T extends string>(
    items: ReadonlyArray<ContextMenuItem<T>>,
    point: Point,
    source: ContextMenuSource,
  ) => {
    const api = readLocalApi();
    if (!api) return null;
    const clicked = await settlePromise(() => api.contextMenu.show(items, point, source));
    return clicked._tag === "Failure" ? null : clicked.value;
  };

  const placeItems = (): ReadonlyArray<ContextMenuItem<GalaxyOpenPlace>> => {
    const labels = {
      here: gt`Open here`,
      beside: gt`Open beside`,
      window: gt`Open in its own window`,
    };
    return input.places.map((id) => ({
      id,
      label: labels[id],
      ...(id === "here"
        ? { detail: gt({ context: "keyboard key" })`Enter` }
        : id === "beside"
          ? { detail: gt({ context: "keyboard keys" })`Shift+Enter` }
          : {}),
    }));
  };

  const archive = async (thread: EnvironmentThreadShell) => {
    const api = readLocalApi();
    if (confirmArchive && api) {
      const confirmed = await settlePromise(() =>
        api.dialogs.confirm(gt`Archive chat "${{ title: thread.title }}"?`),
      );
      if (confirmed._tag === "Failure" || !confirmed.value) return;
    }
    actions.report(await actions.archiveThread(refOf(thread)), gt`Failed to archive chat`);
  };

  const openArchivedMenu = async (
    thread: EnvironmentThreadShell,
    point: Point,
    source: ContextMenuSource,
  ) => {
    const clicked = await show(
      joinMenuGroups<GalaxyOpenPlace | "unarchive" | "copy-thread">([
        placeItems(),
        [
          {
            id: "unarchive",
            label: gt({ context: "verb, take the chat out of the archive" })`Bring back`,
            disabled: !readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
          },
          { id: "copy-thread", label: gt`Copy link` },
        ],
      ]),
      point,
      source,
    );
    if (clicked === null) return;
    if (clicked === "copy-thread") actions.copyLink(thread);
    else if (clicked === "unarchive") actions.unarchive(refOf(thread));
    else input.onOpenThread(refOf(thread), clicked);
  };

  const openSelectionMenu = async (
    threads: ReadonlyArray<EnvironmentThreadShell>,
    point: Point,
    source: ContextMenuSource,
  ) => {
    const count = threads.length;
    const operate = (chats: ReadonlyArray<EnvironmentThreadShell>, triage = false) =>
      chats.every((thread) =>
        triage
          ? threadTriagePermitted(thread.environmentId)
          : readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
      );
    const now = new Date().toISOString();
    const pinned = threads.filter((thread) => thread.pinnedAt != null);
    const unpinned = threads.filter((thread) => thread.pinnedAt == null);
    const unsettled = threads.filter((thread) => thread.settledOverride !== "settled");
    const retitled = threads.filter((thread) => thread.titleRegeneration == null);
    const unread = threads.filter(
      (thread) =>
        canMarkLatestRunUnread(thread.latestRun, thread.source) &&
        threadRuntimeCanArchive(thread.runtime),
    );
    const presets = snoozePresets(threads[0]!);
    const groups = joinableGroups(threads);
    const unpinItem = buildBulkUnpinContextMenuItem({ pinnedCount: pinned.length }, messages);
    const retitleItem = buildBulkTitleRegenerationContextMenuItem(
      { supportedCount: count, actionableCount: retitled.length },
      messages,
    );
    const clicked = await show<string>(
      joinMenuGroups<string>([
        [
          ...(unpinned.length > 0
            ? [
                {
                  id: "pin",
                  label: gt`Pin (${{ count: unpinned.length }})`,
                  disabled: !operate(unpinned),
                },
              ]
            : []),
          ...(unpinItem ? [{ ...unpinItem, disabled: !operate(pinned) }] : []),
          {
            id: "snooze",
            label: gt`Snooze (${{ count }})`,
            disabled:
              !threads.every((thread) => canSnooze(thread, { now })) || !operate(threads, true),
            children: [
              ...presets.map((preset) => ({
                id: `snooze:${preset.id}`,
                label: preset.label,
                detail: preset.whenLabel,
              })),
              { id: "snooze:custom", label: gt`Custom…`, separatorBefore: presets.length > 0 },
            ],
          },
          {
            id: "settle",
            label: gt`Settle (${{ count: unsettled.length }})`,
            disabled: unsettled.length === 0 || !operate(unsettled, true),
          },
          ...(unread.length > 0
            ? [{ id: "mark-unread", label: gt`Mark unread (${{ count: unread.length }})` }]
            : []),
        ],
        [
          ...(retitleItem
            ? [{ ...retitleItem, disabled: retitleItem.disabled || !operate(retitled) }]
            : []),
          ...(groups
            ? buildGroupMenuItems(
                {
                  grouped: threads.some((thread) => thread.group),
                  groups,
                  disabled: !operate(threads),
                },
                messages,
              )
            : []),
        ],
      ]),
      point,
      source,
    );
    if (clicked === null) return;
    if (clicked.startsWith("snooze:")) {
      const choice = await pickSnooze(clicked, presets, threads[0]!);
      if (!choice) return;
      useThreadSelectionStore.getState().clearSelection();
      actions.snoozeMany(threads, choice);
      return;
    }
    useThreadSelectionStore.getState().clearSelection();
    switch (clicked) {
      case "pin":
        // Each pin goes to the top of Pinned, so the last chat is pinned first.
        if (actions.permit(unpinned))
          for (const thread of unpinned.toReversed()) actions.pin(refOf(thread));
        return;
      case "unpin": {
        if (!actions.permit(pinned)) return;
        const confirmation =
          pinned.length > 1 ? actions.requestThreadsUnpinConfirmation(pinned.length) : undefined;
        for (const thread of pinned) actions.unpin(refOf(thread), confirmation);
        return;
      }
      case "settle":
        actions.settleMany(unsettled);
        return;
      case "mark-unread":
        for (const thread of unread) actions.markThreadUnread(refOf(thread));
        return;
      case "regenerate-title":
        if (actions.permit(retitled)) await regenerate(retitled);
        return;
      case "group":
        openThreadGroupDialog({ kind: "add", threads });
        return;
      case "ungroup":
        void setThreadGroups(ungrouped(threads));
        return;
      default: {
        // Read again: a group can be renamed or removed while the menu is open.
        const group = joinableGroups(threads)?.find((entry) => clicked === `group:${entry.id}`);
        if (group) void setThreadGroups(threads.map((thread) => ({ thread, group })));
      }
    }
  };

  const openChatMenu = async (
    thread: EnvironmentThreadShell,
    point: Point,
    source: ContextMenuSource,
    fromSearch: boolean,
  ) => {
    const threadRef = refOf(thread);
    const key = chatKeyOf(thread);
    const loaded = scope.configuredEnvironmentIds.has(thread.environmentId);
    const presets = snoozePresets(thread);
    const now = new Date().toISOString();
    const chatItems = buildSidebarThreadMenuItems(
      {
        canOperate: readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope),
        canTriage: threadTriagePermitted(threadRef.environmentId),
        ...(readEnvironmentThreadGroupsEnabled(thread.environmentId)
          ? { grouped: !!thread.group }
          : {}),
        branch: thread.branch ?? null,
        isPinned: thread.pinnedAt != null,
        isSettled: list.partition.settledThreads.some((entry) => chatKeyOf(entry) === key),
        isSnoozed: list.partition.snoozedThreads.some((entry) => chatKeyOf(entry) === key),
        canSnoozeNow: canSnooze(thread, { now }),
        isRegeneratingTitle: thread.titleRegeneration != null,
        isRunning: !threadRuntimeCanArchive(thread.runtime),
        hasCompletedRun: canMarkLatestRunUnread(thread.latestRun, thread.source),
        canShareWithGuest: appAtomRegistry.get(canShareWithGuestAtom(threadRef.environmentId)),
        canMoveWorkspace: canMoveThreadWorkspace(thread),
        canContinueElsewhere:
          threadCanStartHandoff(thread.handoff) && readCanMoveThreads(threadRef.environmentId),
        canTurnIntoProject: canTurnThreadIntoProject(threadRef),
        canRename: !fromSearch,
        // "Open in its own window" is one of the places above.
        canPopout: false,
        ...(key === list.activeRowKey
          ? { shortcutLabel: (command) => shortcutLabelForCommand(keybindings, command) }
          : {}),
        supports: {
          settlement: loaded,
          snooze: loaded,
          pinning: loaded,
          titleRegeneration: loaded,
        },
        snoozePresets: presets,
        confirmsDelete: true,
      },
      messages,
    ).filter((item) => item.id !== "delete");
    const autoSettle: ReadonlyArray<ContextMenuItem<string>> =
      thread.settledOverride !== "settled" &&
      readEnvironmentSupportsAutoSettleOptOut(thread.environmentId)
        ? [
            {
              id: "auto-settle",
              label: gt`Settle by itself`,
              disabled: !readEnvironmentScope(
                threadRef.environmentId,
                AuthOrchestrationOperateScope,
              ),
              children: [
                {
                  id: "auto-settle:enabled",
                  label: gt`Follow settings`,
                  checked: thread.autoSettleDisabledAt == null,
                },
                {
                  id: "auto-settle:disabled",
                  label: gt({ context: "auto-settle never" })`Never`,
                  checked: thread.autoSettleDisabledAt != null,
                },
              ],
            },
          ]
        : [];
    const settleAt = chatItems.findIndex((item) => item.id === "settle");
    const [first, ...rest]: ReadonlyArray<ContextMenuItem<string>> =
      settleAt === -1
        ? chatItems
        : chatItems.toSpliced(settleAt + 1, 0, ...(autoSettle as never[]));
    const clicked = await show<string>(
      [...placeItems(), ...(first ? [{ ...first, separatorBefore: true }] : []), ...rest],
      point,
      source,
    );
    if (clicked === null) return;
    if (clicked === "here" || clicked === "beside" || clicked === "window") {
      input.onOpenThread(threadRef, clicked);
      return;
    }
    if (
      (clicked.startsWith("auto-settle:") || threadActionRequiresOperate(clicked as never)) &&
      !actions.permit([thread], isThreadTriageAction(clicked))
    )
      return;
    if (clicked.startsWith("snooze:")) {
      const choice = await pickSnooze(clicked, presets, thread);
      if (choice) actions.snooze(threadRef, choice);
      return;
    }
    switch (clicked) {
      case "pin":
        actions.pin(threadRef);
        return;
      case "unpin":
        actions.unpin(threadRef);
        return;
      case "settle":
        actions.settle(threadRef);
        return;
      case "unsettle":
        actions.unsettle(threadRef);
        return;
      case "unsnooze":
        actions.wake(threadRef);
        return;
      case "auto-settle:enabled":
      case "auto-settle:disabled":
        actions.report(
          await actions.setThreadAutoSettle(threadRef, clicked === "auto-settle:enabled"),
          gt`Failed to change when this chat settles`,
        );
        return;
      case "rename":
        rename.start(threadRef, thread.title);
        return;
      case "regenerate-title":
        await regenerate([thread]);
        return;
      case "mark-unread":
        actions.markThreadUnread(threadRef);
        return;
      case "group":
        openThreadGroupDialog({ kind: "add", threads: [thread] });
        return;
      case "ungroup":
        void setThreadGroups(ungrouped([thread]));
        return;
      case "move-workspace":
        openThreadWorkspaceDialog(threadRef, "project");
        return;
      case "continue-elsewhere":
        openThreadHandoffDialog(threadRef);
        return;
      case "share-guest":
        openGuestShareDialog(threadRef);
        return;
      case "turn-into-project":
        if (
          actions.report(
            await actions.turnThreadIntoProject(threadRef),
            gt`Could not turn chat into a project`,
          )
        ) {
          toastManager.add({
            type: "success",
            title: gt`Project created`,
            description: thread.title,
          });
        }
        return;
      case "copy-thread":
        actions.copyLink(thread);
        return;
      case "copy-thread-id":
        copyToClipboard(thread.id, null);
        return;
      case "copy-branch":
        if (thread.branch) copyToClipboard(thread.branch, null);
        return;
      case "copy-path": {
        const path =
          thread.worktreePath ??
          scope.lookups.projectByKey.get(`${thread.environmentId}:${thread.projectId}`)
            ?.workspaceRoot;
        if (path) copyToClipboard(path, null);
        else toastManager.add({ type: "error", title: gt`This chat has no folder to copy` });
        return;
      }
      case "archive":
        await archive(thread);
    }
  };

  return {
    openRowMenu: useStableCallback(
      (
        threadRef: ScopedThreadRef,
        point: Point,
        source: ContextMenuSource,
        fromSearch?: boolean,
      ) => {
        const key = scopedThreadKey(threadRef);
        const { selectedThreadKeys } = useThreadSelectionStore.getState();
        // Search results are not rows that can be picked, so their menu is always for one chat.
        if (!fromSearch && selectedThreadKeys.has(key) && selectedThreadKeys.size > 1) {
          const picked = list.partition.searchableThreads.filter((thread) =>
            selectedThreadKeys.has(chatKeyOf(thread)),
          );
          if (picked.length > 0) {
            void openSelectionMenu(picked, point, source);
            return;
          }
        }
        const thread = list.threads.find((entry) => chatKeyOf(entry) === key);
        if (thread && thread.archivedAt === null) {
          void openChatMenu(thread, point, source, fromSearch === true);
          return;
        }
        const old = archived.chats.find((entry) => chatKeyOf(entry) === key);
        if (old) void openArchivedMenu(old, point, source);
      },
    ),
    openDraftMenu: useStableCallback(
      (draftId: DraftId, point: Point, source: ContextMenuSource) => {
        void (async () => {
          const session = useComposerDraftStore.getState().getDraftSession(draftId);
          if (!session || session.promotedTo) return;
          const projectRef: ScopedProjectRef = {
            environmentId: session.environmentId,
            projectId: session.projectId,
          };
          const group = scope.projectGroups.find((entry) =>
            entry.memberProjectRefs.some(
              (ref) =>
                ref.environmentId === projectRef.environmentId &&
                ref.projectId === projectRef.projectId,
            ),
          );
          const path =
            session.worktreePath ??
            scope.lookups.projectByKey.get(`${session.environmentId}:${session.projectId}`)
              ?.workspaceRoot;
          const clicked = await show(
            buildDraftActionMenuItems(
              {
                hasPath: Boolean(path),
                hasBranch: Boolean(session.branch),
                hasProject: group !== undefined,
              },
              messages,
            ),
            point,
            source,
          );
          if (clicked === "copy-path" && path) copyToClipboard(path, null);
          if (clicked === "copy-branch" && session.branch) copyToClipboard(session.branch, null);
          if (clicked === "project-settings" && group) {
            void router.navigate({
              to: "/projects/$projectKey",
              params: {
                projectKey: getSidebarProjectSettingsKey(
                  group,
                  scope.groupingSettings,
                  scope.projects,
                  projectRef,
                ),
              },
            });
          }
          if (clicked === "discard") {
            // The draft can be sent while the menu is open. A sent draft is not thrown away.
            const current = useComposerDraftStore.getState().getDraftSession(draftId);
            if (current && !current.promotedTo) discardComposerDraft(draftId);
          }
        })();
      },
    ),
  };
}
export type ChatListMenus = ReturnType<typeof useChatListMenus>;
