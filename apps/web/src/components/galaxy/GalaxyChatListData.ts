import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  pickableProjectGroups,
  projectDisplayNamesByKey,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { presentThreadShell, scopeProject } from "@t3tools/client-runtime/state/shell";
import {
  asLaunchingThread,
  createInboxReturnTracker,
  inboxActiveOrder,
} from "@t3tools/client-runtime/state/thread-inbox";
import {
  createMemoizedSettledThreadSorter,
  deriveThreadListShelves,
  partitionThreadList,
  resolveOlderSettledScopes,
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
} from "@t3tools/client-runtime/state/thread-list";
import { activeSortKeys } from "@t3tools/client-runtime/state/thread-sort";
import {
  resolveThreadListRowStatus,
  threadViewGroups,
} from "@t3tools/client-runtime/state/thread-status";
import { resolveListedAncestorThreadRef } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import { useState, useSyncExternalStore } from "react";

import { usePromotingDraftThreadKeys } from "../../composerDraftStore";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useClientSettings } from "../../hooks/useSettings";
import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { useArchivedThreadSnapshots } from "../../lib/archivedThreadsState";
import {
  filterSidebarProjectScopeKeysByEnvironment,
  resolveSidebarProjectScope,
  resolveSidebarProjectScopeKey,
} from "../../sidebarProjectGrouping";
import {
  useAllEnvironmentProjectSnapshotsReady,
  useDelegatedUnderParent,
  useProjects,
  useQuietThreadShells,
  useServerConfigEnvironmentIds,
} from "../../state/entities";
import {
  useConnectedEnvironmentIds,
  useEnvironmentIdentities,
  useEnvironmentMachines,
} from "../../state/environments";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../../state/olderSettledShelf";
import { environmentProjects, projectIconFallbacksByKeyAtom } from "../../state/projects";
import { useUiStateStore } from "../../uiStateStore";
import { sidebarProviderEntriesAtom } from "../Sidebar";
import { resolveThreadLastVisitedAt, useSnoozeWakeClock } from "../Sidebar.logic";
import { useSidebarOutlines } from "../sidebar/SidebarThreadGroup";
import {
  CHAT_LIST_SECTIONS,
  chatKeyOf,
  CLOSED_AT_FIRST,
  isOwnedBy,
  isRequestStatus,
  liftChatsThatAsk,
  type ChatListOwner,
  type ChatListSectionId,
} from "./GalaxyChatList.logic";

const CLOSED_SECTIONS_KEY = "galaxy:chat-list:closed-sections";
const OWNER_KEY = "galaxy:chat-list:owner";
const ClosedSections = Schema.Array(Schema.Literals(CHAT_LIST_SECTIONS));
const Owner = Schema.Literals(["all", "yours", "workers"]);

const NO_ENVIRONMENTS: ReadonlyArray<EnvironmentId> = [];

// T3 keeps the same two for its own sidebar: when a chat came back to Active, and the last sort.
const inboxReturns = createInboxReturnTracker();
const sortSettled = createMemoizedSettledThreadSorter<EnvironmentThreadShell>();

export function useClosedSections() {
  const [closed, setClosed] = useLocalStorage(CLOSED_SECTIONS_KEY, CLOSED_AT_FIRST, ClosedSections);
  return {
    closed: new Set<ChatListSectionId>(closed),
    toggleSection: (id: ChatListSectionId) =>
      setClosed((current) =>
        current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
      ),
  };
}

export const useChatListOwner = () =>
  useLocalStorage<ChatListOwner, string>(OWNER_KEY, "all", Owner);

/** Projects, computers and models by key, and the project and computer filter T3 already keeps. */
export function useChatListScope() {
  const excludedIds = useUiStateStore((store) => store.sidebarExcludedEnvironmentIds);
  const storedScopeKeys = useUiStateStore((store) => store.sidebarProjectScopeKeys);
  const setScopeKeys = useUiStateStore((store) => store.setSidebarProjectScopeKeys);
  const excludedEnvironmentIds: ReadonlySet<EnvironmentId> = new Set(excludedIds);
  const projects = useProjects();
  const environments = useEnvironmentIdentities();
  const configured = useServerConfigEnvironmentIds();
  const connected = useConnectedEnvironmentIds();
  const projectGroups = useSidebarProjectGroups(excludedEnvironmentIds);
  const settings = useClientSettings(selectProjectGroupingSettings);
  const projectIconFallbacksByKey = useAtomValue(projectIconFallbacksByKeyAtom(settings));
  const providerEntriesByEnvironment = useAtomValue(sidebarProviderEntriesAtom);
  const environmentMachineById = useEnvironmentMachines();
  const snapshotsReady = useAllEnvironmentProjectSnapshotsReady();
  const configsReady = useAtomValue(environmentProjects.projectConfigsReadyAtom);
  const scope = resolveSidebarProjectScope({
    groups: projectGroups,
    keys: storedScopeKeys,
    settings,
    canClearMissingScope: snapshotsReady && configsReady,
  });
  return {
    projects,
    environments,
    projectGroups,
    groupingSettings: settings,
    scopeGroups: pickableProjectGroups(projectGroups),
    projectScopeKeys: scope.projectScopeKeys,
    scopedProjectGroups: scope.projectGroups,
    scopedProjectKeys: scope.scopedProjectKeys,
    scopeKey: JSON.stringify([scope.projectScopeKeys, excludedIds]),
    excludedEnvironmentIds,
    configuredEnvironmentIds: configured,
    connectedEnvironmentIds: connected.filter((id) => !excludedEnvironmentIds.has(id)),
    setProjectScopeKeys: setScopeKeys,
    toggleProjectScopeKey: (key: string) =>
      setScopeKeys(
        scope.projectScopeKeys.includes(key)
          ? storedScopeKeys.filter(
              (candidate) =>
                resolveSidebarProjectScopeKey({
                  groups: projectGroups,
                  key: candidate,
                  settings,
                }) !== key,
            )
          : [...storedScopeKeys, key],
      ),
    changeEnvironmentFilter: (next: ReadonlySet<EnvironmentId>) =>
      useUiStateStore.setState({
        sidebarExcludedEnvironmentIds: [...next],
        sidebarProjectScopeKeys: [
          ...filterSidebarProjectScopeKeysByEnvironment({
            groups: projectGroups,
            environmentIds: environments.map((environment) => environment.environmentId),
            keys: storedScopeKeys,
            settings,
            excludedEnvironmentIds: next,
          }),
        ],
      }),
    lookups: {
      projectByKey: new Map(
        projects.map((project) => [`${project.environmentId}:${project.id}`, project] as const),
      ),
      projectDisplayNameByKey: projectDisplayNamesByKey(
        projects,
        projectGroups.map((group) => ({
          key: group.projectKey,
          label: group.displayName,
          memberProjectRefs: group.memberProjectRefs,
        })),
      ),
      projectIconFallbacksByKey,
      environmentLabelById: new Map(
        environments.map((environment) => [environment.environmentId, environment.label] as const),
      ),
      environmentMachineById,
      providerEntriesByEnvironment,
    },
  };
}
export type ChatListScope = ReturnType<typeof useChatListScope>;

/** The key of the row that stands for an open chat. A subagent's chat lists under its parent. */
function rowKeyOf(
  key: string | null,
  threads: ReadonlyArray<EnvironmentThreadShell>,
): string | null {
  const ref = key === null ? null : parseScopedThreadKey(key);
  return ref === null ? null : scopedThreadKey(resolveListedAncestorThreadRef(ref, threads));
}

function onlyRow(threads: ReadonlyArray<EnvironmentThreadShell>, key: string | null) {
  return threads.filter((thread) => chatKeyOf(thread) === key);
}

/** The chats of every section, put there by T3's own list rules. */
export function useChatListThreads(input: {
  readonly scope: ChatListScope;
  readonly owner: ChatListOwner;
  readonly closed: ReadonlySet<ChatListSectionId>;
  readonly activeKey: string | null;
  readonly searching: boolean;
  /** False while the list is not on screen, so nothing extra is read. */
  readonly visible: boolean;
}) {
  const { scope, owner, closed, visible } = input;
  const delegatedUnderParent = useDelegatedUnderParent();
  const localVisits = useUiStateStore((store) => store.threadLastVisitedAtById);
  const allThreads = useQuietThreadShells(input.searching);
  const promoting = usePromotingDraftThreadKeys();
  const inEnvironment = allThreads.filter(
    (thread) => !scope.excludedEnvironmentIds.has(thread.environmentId),
  );
  const threads =
    promoting.length === 0
      ? inEnvironment
      : inEnvironment.map((thread) =>
          promoting.includes(chatKeyOf(thread)) ? asLaunchingThread(thread) : thread,
        );
  const activeRowKey = rowKeyOf(input.activeKey, threads);

  // Two clocks decide a section: a snooze that ends, and a run that just returned.
  const wakeClock = useSnoozeWakeClock(threads);
  const returnsVersion = useSyncExternalStore(inboxReturns.subscribe, inboxReturns.getSnapshot);
  const partition = partitionChats({
    threads: threads.filter((thread) => isOwnedBy(thread, owner)),
    scopedProjectKeys: scope.scopedProjectKeys,
    delegatedUnderParent,
    clockKey: `${wakeClock}:${returnsVersion}`,
  });
  const lastVisitedAt = (thread: EnvironmentThreadShell) =>
    resolveThreadLastVisitedAt(thread.lastVisitedAt, localVisits[chatKeyOf(thread)]);
  const asks = (thread: EnvironmentThreadShell) =>
    isRequestStatus(
      resolveThreadListRowStatus({ ...thread, lastVisitedAt: lastVisitedAt(thread) }),
    );

  const [activity, setActivity] = useLocalStorage(
    "galaxy:chat-list:activity",
    false,
    Schema.Boolean,
  );
  const [project, setProject] = useLocalStorage("galaxy:chat-list:project", false, Schema.Boolean);
  const groups = threadViewGroups(
    [
      ["pinned", partition.pinnedThreads],
      ["active", liftChatsThatAsk(partition.activeThreads, asks)],
      ["working", partition.workingThreads],
      ["snoozed", partition.snoozedThreads],
    ] as const,
    activity,
    project,
  );
  const grouped = groups.flatMap((group) => group.entries);
  const moved = new Set(grouped.map(({ thread }) => chatKeyOf(thread)));
  const remaining = (rows: ReadonlyArray<EnvironmentThreadShell>) =>
    rows.filter((thread) => !moved.has(chatKeyOf(thread)));
  const pinned = remaining(partition.pinnedThreads);
  const active = remaining(partition.activeThreads);
  const working = remaining(partition.workingThreads);
  const snoozed = remaining(partition.snoozedThreads);

  const [settledPage, setSettledPage] = useState({
    scopeKey: scope.scopeKey,
    count: THREAD_LIST_SETTLED_INITIAL_COUNT,
  });
  const settledLimit =
    settledPage.scopeKey === scope.scopeKey ? settledPage.count : THREAD_LIST_SETTLED_INITIAL_COUNT;
  const settledOpen = visible && !closed.has("settled");
  const olderSettled = useOlderSettledShelf({
    scopes: resolveOlderSettledScopes({
      environmentIds: [...scope.configuredEnvironmentIds].filter(
        (id) => !scope.excludedEnvironmentIds.has(id),
      ),
      scopedProjectKeys: scope.scopedProjectKeys,
    }),
    expanded: settledOpen,
    visibleCount: settledLimit,
  });
  const shelves = deriveThreadListShelves({
    workingThreads: working,
    snoozedThreads: snoozed,
    settledThreads: partition.settledThreads,
    workingShelfExpanded: !closed.has("working"),
    snoozedShelfExpanded: !closed.has("snoozed"),
    settledShelfExpanded: !closed.has("settled"),
    workingRouteThreadKey: activeRowKey,
    parkedRouteThreadKey: activeRowKey,
    settledLimit,
    isListedSettled: olderSettled.isListed,
    unloadedSettledCount: olderSettled.unloadedCount(partition.visibleThreads),
  });
  const settledFailed = useOlderSettledShelfGrowth(olderSettled, shelves.listedSettledThreads);

  const rows = {
    pinned: closed.has("pinned") ? onlyRow(pinned, activeRowKey) : pinned,
    active: closed.has("active") ? onlyRow(active, activeRowKey) : liftChatsThatAsk(active, asks),
    working: shelves.visibleWorkingThreads,
    snoozed: shelves.visibleSnoozedThreads,
    settled: shelves.renderedSettledThreads,
  };
  const ordered = [
    ...rows.pinned,
    ...rows.active,
    ...rows.working,
    ...rows.snoozed,
    ...rows.settled,
  ];
  const outlines = useSidebarOutlines({
    sections: [
      ["pinned", rows.pinned],
      ["active", rows.active],
      ["working", rows.working],
      ["snoozed", rows.snoozed],
      ["settled", rows.settled],
    ],
    routeKey: activeRowKey,
    threadKeys: ordered.map(chatKeyOf),
    settledThreads: partition.settledThreads,
    loadedThreads: threads,
  });
  return {
    allThreads,
    threads,
    partition,
    rows,
    ...outlines,
    groups,
    activity,
    setActivity,
    project,
    setProject,
    orderedThreadKeys: [
      ...grouped.map(({ thread }) => chatKeyOf(thread)),
      ...outlines.orderedThreadKeys,
    ],
    activeRowKey,
    lastVisitedAt,
    asks,
    snoozeNow: partition.now,
    counts: {
      pinned: pinned.length,
      active: active.length,
      working: working.length,
      snoozed: snoozed.length,
      settled: shelves.settledCount,
    },
    settled: {
      hiddenCount: settledOpen ? shelves.hiddenSettledCount : 0,
      loading: olderSettled.loading,
      failed: settledFailed,
      retry: olderSettled.retry,
      showMore: () =>
        setSettledPage({
          scopeKey: scope.scopeKey,
          count: settledLimit + THREAD_LIST_SETTLED_PAGE_COUNT,
        }),
    },
  };
}
export type ChatListThreads = ReturnType<typeof useChatListThreads>;

// A function of its own, so the clock it reads is one of its inputs and nothing else reads it.
function partitionChats(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly clockKey: string;
}) {
  const now = new Date().toISOString();
  const observed = inboxReturns.observe(input.threads);
  const partition = partitionThreadList({
    threads: input.threads,
    now,
    scopedProjectKeys: input.scopedProjectKeys,
    delegatedUnderParent: input.delegatedUnderParent,
    workingShelfEnabled: true,
    isWorking: observed.isWorking,
    inboxReturnAt: observed.returnedAt,
    sortSettled,
  });
  return { ...partition, now, returnedAt: observed.returnedAt };
}

/** The keys a dropped chat is placed between, as T3 sorts them. */
export function chatOrderKeys(list: Pick<ChatListThreads, "threads" | "partition">) {
  const pinned = new Map<string, string | null>();
  const active = new Map<string, string | null>();
  for (const thread of list.threads) {
    pinned.set(chatKeyOf(thread), thread.pinOrderKey ?? null);
    active.set(chatKeyOf(thread), thread.activeOrderKey ?? null);
  }
  for (const [thread, key] of activeSortKeys(
    list.partition.activeThreads,
    inboxActiveOrder(list.partition.returnedAt),
    list.partition.visibleThreads,
  )) {
    active.set(chatKeyOf(thread), key);
  }
  return { pinned, active };
}

/** Archived chats live outside the live list, so they are read only while the list is shown. */
export function useArchivedChats(input: {
  readonly scope: ChatListScope;
  readonly owner: ChatListOwner;
  readonly visible: boolean;
}) {
  const { scope } = input;
  const archived = useArchivedThreadSnapshots(
    input.visible ? scope.connectedEnvironmentIds : NO_ENVIRONMENTS,
  );
  const chats = archived.snapshots
    .flatMap(({ environmentId, snapshot }) =>
      snapshot.threads.map((thread) => presentThreadShell(environmentId, thread)),
    )
    .filter(
      (thread) =>
        thread.archivedAt !== null &&
        thread.lineage.relationshipToParent !== "subagent" &&
        thread.lineage.sideChat !== true &&
        isOwnedBy(thread, input.owner) &&
        (scope.scopedProjectKeys === null ||
          scope.scopedProjectKeys.has(`${thread.environmentId}:${thread.projectId}`)),
    )
    .toSorted((left, right) => (right.archivedAt ?? "").localeCompare(left.archivedAt ?? ""));
  return {
    chats,
    projectByKey: new Map(
      archived.snapshots.flatMap(({ environmentId, snapshot }) =>
        snapshot.projects.map(
          (project) =>
            [`${environmentId}:${project.id}`, scopeProject(environmentId, project)] as const,
        ),
      ),
    ),
    loading: archived.isLoading,
    failed: archived.error !== null,
    retry: archived.refresh,
  };
}
export type ArchivedChats = ReturnType<typeof useArchivedChats>;
