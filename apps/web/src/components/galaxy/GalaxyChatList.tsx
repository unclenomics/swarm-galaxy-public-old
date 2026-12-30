import { useAtomValue } from "@effect/atom-react";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  pinnedThreadsByGroup,
  threadGroupDestinations,
  threadGroupPinTargets,
} from "@t3tools/client-runtime/state/thread-groups";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { plural, part, useGT } from "gt-react";
import { PanelLeftCloseIcon, PlusIcon, XIcon } from "lucide-react";
import {
  Fragment,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useId,
  useRef,
  useState,
} from "react";

import type { DraftId } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useClientSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useMarkThreadVisited } from "../../hooks/useThreadActions";
import { shortcutLabelForCommand, threadJumpCommandForIndex } from "../../keybindings";
import { attachSidebarTree } from "../../lib/sidebarTree";
import { cn, isMacPlatform } from "../../lib/utils";
import { groupIconColor } from "../../projectIconColors";
import { useSidebarPendingFileDropStore } from "../../sidebarPendingFileDropStore";
import { readEnvironmentThreadGroupsEnabled } from "../../state/entities";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { threadTriagePermitted } from "../../state/use-orchestration-command";
import { threadPopoutsSupported } from "../../threadPopoutStore";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  isSidebarNestedLinkClick,
  isTrailingDoubleClick,
  resolveSidebarSweepKeys,
  sidebarThreadKeyAtY,
  type SidebarSection,
  useThreadJumpHintsVisible,
} from "../Sidebar.logic";
import { SidebarPointerSensor } from "../Sidebar.pointer";
import { type SidebarRouteReveal, useActiveRowReveal } from "../sidebar/routeReveal";
import {
  SidebarDraftBlock,
  useDraftTerminalLabels,
  useSidebarDrafts,
} from "../sidebar/SidebarDraftBlock";
import { SidebarThreadGroup } from "../sidebar/SidebarThreadGroup";
import type { SidebarSweepAction } from "../sidebar/SidebarThreadRow";
import { SidebarThreadUndoNotice } from "../sidebar/SidebarThreadUndoNotice";
import { openThreadGroupDialog } from "../ThreadGroupDialog";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import "./GalaxyChatList.css";
import { chatKeyOf, type ChatListSectionId, type GalaxyOpenPlace } from "./GalaxyChatList.logic";
import { useChatListActions, useChatRename, useHiddenChatMigration } from "./GalaxyChatListActions";
import {
  useArchivedChats,
  useChatListOwner,
  useChatListScope,
  useChatListThreads,
  useClosedSections,
} from "./GalaxyChatListData";
import { useChatListDrag } from "./GalaxyChatListDrag";
import { GalaxyChatListFilters } from "./GalaxyChatListFilters";
import { useChatListKeys } from "./GalaxyChatListKeys";
import { useChatListMenus } from "./GalaxyChatListMenus";
import { GalaxyChatListRail } from "./GalaxyChatListRail";
import { CHAT_ROW_LAYOUT, type ChatRowHandlers, GalaxyChatListRow } from "./GalaxyChatListRow";
import {
  type ChatSearchResult,
  GalaxyChatListSearchResults,
  useChatListSearch,
  useChatSearchKeys,
} from "./GalaxyChatListSearch";
import { GalaxyChatListSection, useChatSectionNames } from "./GalaxyChatListSection";
import type { GalaxyThreadListProps } from "./GalaxyThreadList";

const ARCHIVED_PAGE_SIZE = 30;
const SWEEP_DISTANCE_PX = 5;
const EVERY_PLACE: ReadonlyArray<GalaxyOpenPlace> = threadPopoutsSupported
  ? ["here", "beside", "window"]
  : ["here", "beside"];

/** Every chat in T3's own order and sections, in the look of Swarm Galaxy. */
export function GalaxyChatList({
  onOpen,
  activeThreadKey,
  openThreadKeys,
  folded,
  onFoldedChange,
  visible,
  ticketNames,
  onNewChat,
  onClose,
}: GalaxyThreadListProps) {
  const gt = useGT();
  const names = useChatSectionNames();
  const resultsId = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const groupTint = useClientSettings((settings) => settings.sidebarThreadGroupTint);
  const [query, setQuery] = useState("");
  const [archivedLimit, setArchivedLimit] = useState(ARCHIVED_PAGE_SIZE);
  const { closed, toggleSection } = useClosedSections();
  const [owner, setOwner] = useChatListOwner();
  const scope = useChatListScope();
  const { lookups } = scope;
  const list = useChatListThreads({
    scope,
    owner,
    closed,
    activeKey: activeThreadKey,
    searching: query.trim().length > 0,
    visible: visible && !folded,
  });
  const archived = useArchivedChats({ scope, owner, visible: visible && !folded });
  const activeRef = activeThreadKey === null ? null : parseScopedThreadKey(activeThreadKey);
  const activeDraftId =
    activeThreadKey?.startsWith("draft:") === true ? activeThreadKey.slice("draft:".length) : null;

  const openListed = useStableCallback((threadRef: ScopedThreadRef, place: GalaxyOpenPlace) => {
    useThreadSelectionStore.getState().clearSelection();
    onOpen({ kind: "server", threadRef }, place);
  });
  const actions = useChatListActions({
    list,
    activeKey: activeThreadKey,
    openKeys: new Set(openThreadKeys),
    onOpenThread: openListed,
  });
  const openThread = useStableCallback((threadRef: ScopedThreadRef, place: GalaxyOpenPlace) => {
    const key = scopedThreadKey(threadRef);
    if (!archived.chats.some((thread) => chatKeyOf(thread) === key)) {
      openListed(threadRef, place);
      return;
    }
    // An archived chat has no page of its own, so opening one takes it out of the archive.
    void actions.unarchiveThread(threadRef).then((result) => {
      if (actions.report(result, gt`Failed to bring back chat`)) openListed(threadRef, place);
    });
  });
  const rename = useChatRename(actions);
  const menus = useChatListMenus({
    list,
    archived,
    scope,
    actions,
    rename,
    places: EVERY_PLACE,
    onOpenThread: openThread,
  });
  const drag = useChatListDrag({ list, scope, actions });
  useHiddenChatMigration({
    scope,
    threads: list.allThreads,
    settleThread: actions.settleThread,
  });
  const markVisited = useMarkThreadVisited();
  const newThread = useNewThreadHandler();

  const search = useChatListSearch({ query, list, archived, scope, ticketNames });
  const pickResult = (result: ChatSearchResult, place: GalaxyOpenPlace) =>
    openThread(scopeThreadRef(result.thread.environmentId, result.thread.id), place);
  const searchKeys = useChatSearchKeys({ query, setQuery, search, onPick: pickResult });
  const showsResults = search.searching || searchKeys.showRecent;

  const draftTerminalLabels = useDraftTerminalLabels();
  const { draftIds, routeDraftComposer } = useSidebarDrafts(
    scope.scopedProjectKeys,
    activeDraftId,
    draftTerminalLabels,
    scope.excludedEnvironmentIds,
  );
  const listsDrafts = owner !== "workers" && draftIds.length > 0;
  const openDraft = useStableCallback((draftId: DraftId) => {
    onOpen({ kind: "draft", draftId }, "here");
  });
  const dropFiles = useStableCallback((target: ScopedThreadRef | DraftId, files: File[]) => {
    if (typeof target === "string") openDraft(target);
    else openThread(target, "here");
    useSidebarPendingFileDropStore.getState().queuePendingFileDrop({ target, files });
  });

  const rowKeys = [
    ...(listsDrafts && !closed.has("drafts") ? draftIds.map((id) => `draft:${id}`) : []),
    ...list.orderedThreadKeys,
  ];
  useChatListKeys({
    rootRef,
    rowKeys,
    activeRowKey: activeDraftId === null ? list.activeRowKey : activeThreadKey,
    activeThreadRef: activeRef,
    onOpenRow: (key) => {
      const draftId = draftIds.find((id) => `draft:${id}` === key);
      if (draftId !== undefined) openDraft(draftId);
      const threadRef = draftId === undefined ? parseScopedThreadKey(key) : null;
      if (threadRef !== null) openThread(threadRef, "here");
    },
    onCopyLink: (threadRef) => {
      const key = scopedThreadKey(threadRef);
      const thread = [...list.threads, ...archived.chats].find((entry) => chatKeyOf(entry) === key);
      if (thread) actions.copyLink(thread);
    },
  });
  const showJumpHints = useThreadJumpHintsVisible(keybindings, activeRef);
  const jumpLabels = new Map<string, string>();
  if (showJumpHints) {
    for (const [index, key] of rowKeys.entries()) {
      const command = threadJumpCommandForIndex(index);
      if (!command) break;
      const label = shortcutLabelForCommand(keybindings, command);
      if (label) jumpLabels.set(key, label);
    }
  }
  const [reveal] = useState<SidebarRouteReveal>(() => ({ observedKey: null, pendingKey: null }));
  const revealActiveRow = useActiveRowReveal(reveal, list.activeRowKey);

  const sweepSensor = useRef<SidebarPointerSensor | null>(null);
  const [sweep, setSweep] = useState<{
    readonly action: SidebarSweepAction;
    readonly keys: ReadonlySet<string>;
  } | null>(null);
  const sectionByKey = new Map<string, SidebarSection>(
    (
      Object.entries(list.rows) as [SidebarSection, ReadonlyArray<EnvironmentThreadShell>][]
    ).flatMap(([section, threads]) =>
      threads.map((thread) => [chatKeyOf(thread), section] as const),
    ),
  );
  for (const group of list.groups) {
    for (const entry of group.entries) sectionByKey.set(chatKeyOf(entry.thread), entry.section);
  }
  // Press Settle, Un-settle or Wake and draw over more rows to do the same to all of them.
  const startSweep = useStableCallback(
    (threadRef: ScopedThreadRef, action: SidebarSweepAction, event: PointerEvent) => {
      const origin = scopedThreadKey(threadRef);
      const section = sectionByKey.get(origin);
      let target: string | null = null;
      let swept: string[] = [];
      const sweepTo = (key: string | null) => {
        if (key === null || key === target) return;
        target = key;
        swept = resolveSidebarSweepKeys(
          list.orderedThreadKeys,
          origin,
          key,
          (candidate) => sectionByKey.get(candidate) === section,
        );
        setSweep({ action, keys: new Set(swept) });
      };
      sweepSensor.current = new SidebarPointerSensor({
        active: origin,
        event,
        options: {
          distance: SWEEP_DISTANCE_PX,
          onAttach: () => {},
          onFinish: () => {
            sweepSensor.current = null;
            setSweep(null);
          },
        },
        onPending: () => {},
        onStart: () => sweepTo(origin),
        onMove: ({ y }) => sweepTo(listRef.current && sidebarThreadKeyAtY(listRef.current, y)),
        onEnd: () => {
          const keys = new Set(swept);
          const threads = list.threads.filter((thread) => keys.has(chatKeyOf(thread)));
          if (action === "settle") {
            actions.settleMany(threads);
            return;
          }
          if (!actions.permit(threads, true)) return;
          for (const thread of threads) {
            const ref = scopeThreadRef(thread.environmentId, thread.id);
            if (action === "unsettle") actions.unsettle(ref);
            else actions.wake(ref);
          }
        },
        onCancel: () => {},
        onAbort: () => {},
      });
    },
  );

  const clickRow = useStableCallback((event: MouseEvent, threadRef: ScopedThreadRef) => {
    if (isSidebarNestedLinkClick(event.target)) return;
    const key = scopedThreadKey(threadRef);
    const { toggleThread, rangeSelectTo, hasSelection } = useThreadSelectionStore.getState();
    const listedActive =
      list.activeRowKey !== null && list.orderedThreadKeys.includes(list.activeRowKey)
        ? list.activeRowKey
        : null;
    if (isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey) {
      event.preventDefault();
      toggleThread(key, listedActive);
      return;
    }
    if (event.shiftKey) {
      event.preventDefault();
      if (hasSelection()) rangeSelectTo(key, list.orderedThreadKeys, listedActive);
      else openThread(threadRef, "beside");
      return;
    }
    // The second click of a double-click renames.
    if (isTrailingDoubleClick(event.detail) && activeThreadKey === key) return;
    openThread(threadRef, "here");
  });
  const handlers: ChatRowHandlers = {
    onClick: clickRow,
    onOpen: openThread,
    onContextMenu: menus.openRowMenu,
    onPin: actions.pin,
    onUnpin: actions.unpin,
    onSettle: actions.settle,
    onUnsettle: actions.unsettle,
    onSnooze: actions.snooze,
    onWake: actions.wake,
    onUnarchive: actions.unarchive,
    onSweepStart: startSweep,
    onAcknowledgeWoke: useStableCallback(markVisited),
    onFileDrop: dropFiles,
    onPress: drag.onPress,
    onDragStart: drag.onDragStart,
    onDragEnd: drag.onDragEnd,
  };
  const picked = useThreadSelectionStore((state) => state.selectedThreadKeys);

  if (!visible) return null;
  if (folded) {
    return (
      <div
        ref={rootRef}
        // oxlint-disable-next-line shadcn/no-unknown-classes -- styled in ./GalaxyChatList.css
        className="galaxy-chat-list flex h-full min-h-0 w-13 flex-col"
        data-galaxy-thread-list="folded"
      >
        <GalaxyChatListRail
          list={list}
          openKeys={openThreadKeys}
          activeKey={activeThreadKey}
          lookups={lookups}
          ticketNames={ticketNames}
          onOpen={openThread}
          onContextMenu={menus.openRowMenu}
          onUnfold={onFoldedChange ? () => onFoldedChange(false) : undefined}
        />
        <ul role="presentation" className="flex h-6 shrink-0 px-1 empty:hidden">
          <SidebarThreadUndoNotice />
        </ul>
      </div>
    );
  }

  const canOperate = (threads: ReadonlyArray<EnvironmentThreadShell>, triage = false) =>
    threads.every((thread) =>
      triage
        ? threadTriagePermitted(thread.environmentId)
        : readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
    );
  const pinnedByGroup = pinnedThreadsByGroup(list.threads);
  const paneOf = (key: string) => {
    const index = openThreadKeys.length > 1 ? openThreadKeys.indexOf(key) : -1;
    return index === -1 ? null : index + 1;
  };
  const row = (
    thread: EnvironmentThreadShell,
    section: SidebarSection | "archived",
    parentRow?: string,
  ) => {
    const key = chatKeyOf(thread);
    return (
      <GalaxyChatListRow
        key={key}
        thread={thread}
        section={section}
        now={list.snoozeNow}
        isActive={list.activeRowKey === key}
        pane={paneOf(key)}
        indented={parentRow !== undefined}
        parentRow={parentRow}
        drop={drag.over?.id === key ? drag.over.edge : null}
        dragged={drag.dragKey === key}
        sweepAction={sweep?.keys.has(key) ? sweep.action : null}
        jumpLabel={jumpLabels.get(key) ?? null}
        lookups={lookups}
        timestampFormat={timestampFormat}
        ticketNames={ticketNames}
        editing={rename.editing?.key === key ? rename.editing.title : null}
        rename={rename}
        handlers={handlers}
        revealRef={revealActiveRow}
      />
    );
  };
  const groupHeading = (outline: NonNullable<ReturnType<typeof list.outlines.get>>) => {
    const pinTargets = threadGroupPinTargets(
      { section: outline.section, groupId: outline.group.id },
      outline.members,
      pinnedByGroup,
    );
    const everyMember = () =>
      list.threads.filter(
        (thread) => thread.group?.id === outline.group.id && thread.archivedAt === null,
      );
    const each = (
      threads: ReadonlyArray<EnvironmentThreadShell>,
      run: (threadRef: ScopedThreadRef) => void,
    ) => {
      for (const thread of threads) run(scopeThreadRef(thread.environmentId, thread.id));
    };
    return (
      <SidebarThreadGroup
        outline={outline}
        tint={groupTint ? groupIconColor(outline.group.icon) : undefined}
        canEdit={canOperate(outline.members)}
        canSettle={canOperate(outline.members, true)}
        canPin={pinTargets.length > 0 && canOperate(pinTargets)}
        draggable={false}
        contextDrag={false}
        timestampFormat={timestampFormat}
        onToggle={() => list.toggleGroup(outline.section, outline.group.id)}
        onPin={() => {
          if (!actions.permit(pinTargets)) return;
          if (outline.section === "pinned") {
            const confirmation = actions.requestThreadGroupUnpinConfirmation(outline.group.name);
            each(pinTargets, (threadRef) => actions.unpin(threadRef, confirmation));
          } else each(pinTargets.toReversed(), actions.pin);
        }}
        onSettle={() => {
          if (outline.section !== "settled") actions.settleMany(outline.members);
          else if (actions.permit(outline.members, true)) each(outline.members, actions.unsettle);
        }}
        onSnooze={(choice) => actions.snoozeMany(outline.members, choice)}
        onWake={() => {
          if (actions.permit(outline.members, true)) each(outline.members, actions.wake);
        }}
        onEdit={(kind) => {
          const threads = everyMember();
          if (actions.permit(threads))
            openThreadGroupDialog({ kind, group: outline.group, threads });
        }}
        newThreadDestinations={() =>
          threadGroupDestinations({
            members: everyMember(),
            projectLabel: ({ environmentId, projectId }) => {
              const key = `${environmentId}:${projectId}` as const;
              const project = lookups.projectByKey.get(key);
              return project &&
                project.archivedAt == null &&
                scope.connectedEnvironmentIds.includes(environmentId) &&
                readEnvironmentThreadGroupsEnabled(environmentId) &&
                readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
                ? (lookups.projectDisplayNameByKey.get(key) ?? project.title)
                : null;
            },
            environmentLabel: (environmentId) =>
              lookups.environmentLabelById.get(environmentId) ?? null,
          })
        }
        onNewThread={(projectRef) => void newThread(projectRef, { group: outline.group })}
      />
    );
  };
  const rowsOf = (section: SidebarSection, threads: ReadonlyArray<EnvironmentThreadShell>) => {
    let groupId: string | null = null;
    return threads.map((thread) => {
      const key = chatKeyOf(thread);
      const outline = list.outlines.get(key);
      const heading = outline && outline.id !== groupId ? outline : null;
      groupId = outline?.id ?? null;
      const hidden = outline?.collapsed === true && list.activeRowKey !== key;
      if (heading === null) return hidden ? null : row(thread, section, outline?.id);
      return (
        <Fragment key={key}>
          <div
            role="listitem"
            // oxlint-disable-next-line shadcn/no-unknown-classes -- styled in ./GalaxyChatList.css
            className="galaxy-chat-group"
          >
            <ul role="presentation" className="contents">
              {groupHeading(heading)}
            </ul>
          </div>
          {hidden ? null : row(thread, section, outline?.id)}
        </Fragment>
      );
    });
  };
  const section = (
    id: ChatListSectionId,
    count: number | null,
    rows: ReactNode,
    action?: ReactNode,
  ) => (
    <GalaxyChatListSection
      key={id}
      id={id}
      name={names[id]}
      count={count}
      open={!closed.has(id)}
      dropInto={drag.over?.id === `section:${id}`}
      action={action}
      onToggle={() => toggleSection(id)}
    >
      {rows}
    </GalaxyChatListSection>
  );
  const threadSection = (
    id: SidebarSection,
    threads: ReadonlyArray<EnvironmentThreadShell>,
    extra?: { readonly action?: ReactNode; readonly after?: ReactNode },
  ) => {
    const canTakeDrop = id === "pinned" || id === "active" || id === "settled";
    if (list.counts[id] === 0 && !(drag.dragging && canTakeDrop)) return null;
    return section(
      id,
      list.counts[id],
      <>
        {threads.length === 0 ? null : (
          <div role="list" aria-label={names[id]}>
            {rowsOf(id, threads)}
          </div>
        )}
        {extra?.after}
      </>,
      extra?.action,
    );
  };

  const groupNames = {
    running: gt`Running`,
    input: gt`Waiting for input`,
    limit: gt`Usage limit`,
    inactive: gt`Inactive`,
    all: "",
  };
  const time = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  const total =
    list.groups.reduce((sum, group) => sum + group.entries.length, 0) +
    Object.values(list.counts).reduce((sum, count) => sum + count, 0) +
    archived.chats.length +
    (listsDrafts ? draftIds.length : 0);
  const filtered =
    owner !== "all" || scope.projectScopeKeys.length > 0 || scope.excludedEnvironmentIds.size > 0;
  const shownArchived = closed.has("archived") ? [] : archived.chats.slice(0, archivedLimit);
  const pickedThreads = list.threads.filter((thread) => picked.has(chatKeyOf(thread)));
  const moreClass =
    "flex h-7.5 w-full cursor-pointer items-center px-3 text-start text-xs text-(--ink-secondary) hover:bg-(--bg-surface-2) hover:text-(--ink-primary) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--accent-65) disabled:opacity-60";

  return (
    <div
      ref={rootRef}
      // oxlint-disable-next-line shadcn/no-unknown-classes -- styled in ./GalaxyChatList.css
      className="galaxy-chat-list flex min-h-0 flex-1 flex-col"
      data-galaxy-thread-list=""
      data-chat-dragging={drag.dragging ? "" : undefined}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        if (useThreadSelectionStore.getState().hasSelection()) {
          event.preventDefault();
          event.stopPropagation();
          useThreadSelectionStore.getState().clearSelection();
          return;
        }
        event.stopPropagation();
        onClose();
      }}
      {...drag.listHandlers}
    >
      <GalaxyChatListFilters
        searchRef={searchRef}
        resultsId={resultsId}
        query={query}
        keys={searchKeys}
        scope={scope}
        owner={owner}
        onOwnerChange={setOwner}
      />
      <div className="flex shrink-0 gap-1 px-2 pb-1">
        {(
          [
            [gt`Activity`, list.activity, list.setActivity],
            [gt`Project`, list.project, list.setProject],
          ] as const
        ).map(([label, on, toggle]) => (
          <button
            key={label}
            type="button"
            aria-pressed={on}
            onClick={() => toggle(!on)}
            className="min-h-7 min-w-0 flex-1 cursor-pointer rounded-md border border-transparent text-xs text-(--ink-secondary) hover:bg-(--bg-surface-2) focus-visible:outline-2 focus-visible:outline-(--accent-65) aria-pressed:border-(--accent-65) aria-pressed:bg-(--accent-15) aria-pressed:text-(--ink-primary)"
          >
            {on ? <span aria-hidden>✓ </span> : null}
            {label}
          </button>
        ))}
      </div>
      <div
        ref={(element) => {
          listRef.current = element;
          return attachSidebarTree(element);
        }}
        data-slot="scroll-area-viewport"
        className={cn(
          "min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2",
          sweep !== null && "**:pointer-events-none",
        )}
      >
        {showsResults ? (
          <GalaxyChatListSearchResults
            listId={resultsId}
            query={query}
            search={search}
            keys={searchKeys}
            lookups={lookups}
            activeKey={list.activeRowKey}
            ticketNames={ticketNames}
            onContextMenu={(threadRef, point, source) =>
              menus.openRowMenu(threadRef, point, source, true)
            }
          />
        ) : (
          <>
            {listsDrafts
              ? section(
                  "drafts",
                  draftIds.length,
                  closed.has("drafts") ? null : (
                    <ul
                      aria-label={names.drafts}
                      // oxlint-disable-next-line shadcn/no-unknown-classes -- styled in ./GalaxyChatList.css
                      className="galaxy-chat-drafts"
                    >
                      <SidebarDraftBlock
                        draftIds={draftIds}
                        routeDraftComposer={routeDraftComposer}
                        terminalLabels={draftTerminalLabels}
                        jumpLabelByDraftId={
                          new Map(
                            draftIds.flatMap((id) => {
                              const label = jumpLabels.get(`draft:${id}`);
                              return label ? [[id, label] as const] : [];
                            }),
                          )
                        }
                        projectByKey={lookups.projectByKey}
                        projectIconFallbacksByKey={lookups.projectIconFallbacksByKey}
                        projectDisplayNameByKey={lookups.projectDisplayNameByKey}
                        routeDraftId={activeDraftId}
                        layout={CHAT_ROW_LAYOUT}
                        onNavigateToDraft={openDraft}
                        onDraftContextMenu={menus.openDraftMenu}
                        onFileDropDraft={dropFiles}
                      />
                    </ul>
                  ),
                )
              : null}
            {list.groups.map(({ key, state, name, entries }) => {
              const project =
                name === "other" ? gt`Other` : name === "saas" ? "SaaS" : name.toUpperCase();
              const label = [groupNames[state], project].filter(Boolean).join(" · ");
              return (
                <section key={key} aria-label={label} data-chat-view={key}>
                  <h3 className="flex flex-wrap items-center gap-x-2 px-3 py-1 text-xs font-semibold text-(--ink-secondary)">
                    {label}
                    <span className="tabular-nums">{entries.length}</span>
                  </h3>
                  <div role="list" aria-label={label}>
                    {entries.map(({ thread, section }) => {
                      const reset = thread.runtime?.usageLimitResetAt;
                      const retry = thread.limitRecovery;
                      return (
                        <Fragment key={chatKeyOf(thread)}>
                          {row(thread, section)}
                          {state === "limit" ? (
                            <div className="flex flex-wrap gap-x-2 px-3 pb-1 text-xs text-(--ink-secondary)">
                              <span>
                                {reset
                                  ? gt`Resets ${{ time: time.format(Date.parse(reset)) }}`
                                  : gt`Reset unknown`}
                              </span>
                              {retry?.autoResume && retry.runId === thread.latestRun?.runId ? (
                                <span>{gt`Retry ${{ time: time.format(Date.parse(retry.resetAt)) }}`}</span>
                              ) : null}
                            </div>
                          ) : null}
                        </Fragment>
                      );
                    })}
                  </div>
                </section>
              );
            })}
            {threadSection("pinned", list.rows.pinned)}
            {threadSection("active", list.rows.active, {
              action:
                actions.readyToSettle.length > 0 ? (
                  <SharedTooltipTrigger
                    side="bottom"
                    label={gt`${plural(
                      { count: actions.readyToSettle.length },
                      {
                        one: part`Puts away ${{ count: actions.readyToSettle.length }} finished chat you have read`,
                        other: part`Puts away ${{ count: actions.readyToSettle.length }} finished chats you have read`,
                      },
                    )}`}
                    render={
                      <button
                        type="button"
                        data-galaxy-settle-finished=""
                        className="h-6 shrink-0 cursor-pointer rounded-xs px-1.5 text-xs text-(--ink-secondary) hover:bg-(--accent-15) hover:text-(--accent-80) focus-visible:outline-2 focus-visible:outline-(--accent-65)"
                        onClick={() => actions.settleMany(actions.readyToSettle)}
                      >
                        {gt`Settle finished`}
                      </button>
                    }
                  />
                ) : null,
            })}
            {threadSection("working", list.rows.working)}
            {threadSection("snoozed", list.rows.snoozed)}
            {threadSection("settled", list.rows.settled, {
              after: closed.has("settled") ? null : list.settled.failed ? (
                <button type="button" className={moreClass} onClick={list.settled.retry}>
                  {gt`Older chats could not be loaded. Try again`}
                </button>
              ) : list.settled.hiddenCount > 0 ? (
                <button
                  type="button"
                  className={moreClass}
                  disabled={list.settled.loading}
                  onClick={list.settled.showMore}
                >
                  {list.settled.loading ? gt`Loading…` : gt`Show more`}
                </button>
              ) : null,
            })}
            {archived.chats.length > 0 || archived.failed
              ? section(
                  "archived",
                  archived.failed ? null : archived.chats.length,
                  closed.has("archived") ? null : (
                    <>
                      {shownArchived.length === 0 ? null : (
                        <div role="list" aria-label={names.archived}>
                          {shownArchived.map((thread) => row(thread, "archived"))}
                        </div>
                      )}
                      {archived.failed ? (
                        <button type="button" className={moreClass} onClick={archived.retry}>
                          {gt`Archived chats could not be loaded. Try again`}
                        </button>
                      ) : archived.chats.length > archivedLimit ? (
                        <button
                          type="button"
                          className={moreClass}
                          onClick={() => setArchivedLimit((limit) => limit + ARCHIVED_PAGE_SIZE)}
                        >
                          {gt`Show more`}
                        </button>
                      ) : null}
                    </>
                  ),
                )
              : null}
            {total === 0 && !archived.loading ? (
              <div className="flex flex-col items-center gap-3 px-3 py-8 text-center text-xs text-(--ink-secondary)">
                <span>{filtered ? gt`No chats match these filters` : gt`No chats yet`}</span>
                {filtered ? null : (
                  <button
                    type="button"
                    data-galaxy-new-chat=""
                    className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xs border border-(--accent-45) px-3 text-(--accent-80) hover:bg-(--accent-15)"
                    onClick={onNewChat}
                  >
                    <PlusIcon className="size-3.5" aria-hidden />
                    {gt`New chat`}
                  </button>
                )}
              </div>
            ) : null}
          </>
        )}
      </div>
      {pickedThreads.length > 1 ? (
        <div
          data-galaxy-chats-picked=""
          className="flex h-9 shrink-0 items-center gap-1 border-t border-(--line-strong) bg-(--accent-15) px-2 text-xs text-(--ink-primary)"
        >
          <span role="status" className="min-w-0 flex-1 truncate">
            {gt`${{ count: pickedThreads.length }} chats picked`}
          </span>
          <button
            type="button"
            className="h-6.5 cursor-pointer rounded-xs px-2 font-semibold text-(--accent-80) hover:bg-(--bg-surface-2)"
            onClick={() => {
              useThreadSelectionStore.getState().clearSelection();
              actions.settleMany(pickedThreads);
            }}
          >
            {gt({ context: "verb, put finished chats away" })`Settle`}
          </button>
          <button
            type="button"
            aria-label={gt`Stop picking chats`}
            className="inline-flex size-6.5 cursor-pointer items-center justify-center rounded-xs text-(--ink-secondary) hover:bg-(--bg-surface-2)"
            onClick={() => useThreadSelectionStore.getState().clearSelection()}
          >
            <XIcon className="size-3.5" aria-hidden />
          </button>
        </div>
      ) : null}
      <div
        // oxlint-disable-next-line shadcn/no-unknown-classes -- styled in ./GalaxyChatList.css
        className="galaxy-chat-list-foot"
      >
        {onFoldedChange ? (
          <SharedTooltipTrigger
            side="top"
            label={gt`Fold the list to icons`}
            render={
              <button
                type="button"
                aria-label={gt`Fold the list to icons`}
                className="inline-flex size-6.5 shrink-0 cursor-pointer items-center justify-center rounded-xs text-(--ink-secondary) hover:bg-(--bg-surface-2) hover:text-(--ink-primary)"
                onClick={() => onFoldedChange(true)}
              >
                <PanelLeftCloseIcon className="size-4 rtl:-scale-x-100" aria-hidden />
              </button>
            }
          />
        ) : null}
        <ul role="presentation" className="flex min-w-0 flex-1">
          <SidebarThreadUndoNotice />
        </ul>
      </div>
    </div>
  );
}
