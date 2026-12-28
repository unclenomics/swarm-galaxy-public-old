import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { canLeadThreadList, searchThreadList } from "@t3tools/client-runtime/state/thread-list";
import {
  filterSearchableThreads,
  groupProjectIdsByEnvironment,
  leadFor,
  nextShownOrder,
  threadSearchMatchKey,
  threadSearchSubject,
  threadTitleMatchesQuery,
  type EnvironmentThreadSearchMatch,
  type ShownOrder,
} from "@t3tools/client-runtime/state/thread-search";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import { foldSearchQuery, rankMessageMatches } from "@t3tools/shared/paletteSearch";
import { useGT } from "gt-react";
import { HistoryIcon } from "lucide-react";
import { type KeyboardEvent, useState } from "react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import { useSearchQueryHistoryStore } from "../../searchQueryHistoryStore";
import { useThreadSearch } from "../../state/queries";
import { textDirection } from "../../textDirection";
import { findForMessageMatch, openThreadFindOnQuery } from "../chat/threadFindStore";
import { RelativeTimeLabel, SidebarProviderStack } from "../sidebar/SidebarThreadRow";
import { ThreadSearchMatchExcerpt } from "../ThreadSearchMatch";
import { ThreadSearchPullRequestNumber } from "../ThreadStatusIndicators";
import { chatKeyOf, shownChatTitle, type GalaxyOpenPlace } from "./GalaxyChatList.logic";
import type { ArchivedChats, ChatListScope, ChatListThreads } from "./GalaxyChatListData";

const ARCHIVED_RESULT_LIMIT = 20;
const NO_PROVIDERS = new Map<never, never>();
const NO_ENVIRONMENTS: ReadonlyArray<never> = [];

export type ChatSearchPlace = "settled" | "archived" | "snoozed" | null;
export interface ChatSearchResult {
  readonly thread: EnvironmentThreadShell;
  readonly match: EnvironmentThreadSearchMatch | null;
  /** Where the chat was put away, so an old one is not taken for a current one. */
  readonly place: ChatSearchPlace;
}

/**
 * Searches titles and every message, as T3's own thread list does. Settled chats are part of it.
 * Archived chats come last, the ones found by title first.
 */
export function useChatListSearch(input: {
  readonly query: string;
  readonly list: ChatListThreads;
  readonly archived: ArchivedChats;
  readonly scope: ChatListScope;
  readonly ticketNames: ReadonlyMap<string, string> | undefined;
}) {
  const { query, list, archived, scope, ticketNames } = input;
  const { lookups } = scope;
  const searching = query.trim().length > 0;
  const projectScope =
    scope.scopedProjectGroups.length === 0
      ? {}
      : {
          projectIdsByEnvironment: groupProjectIdsByEnvironment(
            scope.scopedProjectGroups.flatMap((group) => group.memberProjectRefs),
          ),
        };
  const archivedSearch = useThreadSearch(
    archived.chats.length === 0 ? NO_ENVIRONMENTS : scope.connectedEnvironmentIds,
    query,
    { ...projectScope, archived: true },
  );
  const search = useThreadSearch(scope.connectedEnvironmentIds, query, {
    ...projectScope,
    ...(lookups.environmentLabelById.size > 1
      ? { environmentLabels: Object.fromEntries(lookups.environmentLabelById) }
      : {}),
  });

  // A worker chat is found by its ticket's name as well as by the codes in its title.
  const original = new Map<string, EnvironmentThreadShell>();
  const candidates = searching
    ? filterSearchableThreads(list.partition.searchableThreads).map((thread) => {
        original.set(chatKeyOf(thread), thread);
        const shown = shownChatTitle(thread.title, ticketNames);
        return shown === thread.title ? thread : { ...thread, title: `${shown} ${thread.title}` };
      })
    : [];
  const projectTitleOf = (thread: EnvironmentThreadShell) => {
    const key = `${thread.environmentId}:${thread.projectId}` as const;
    const project = lookups.projectByKey.get(key);
    return project && !project.isScratch
      ? (lookups.projectDisplayNameByKey.get(key) ?? project.title)
      : null;
  };
  const environmentLabelOf =
    lookups.environmentLabelById.size > 1
      ? (thread: EnvironmentThreadShell) =>
          lookups.environmentLabelById.get(thread.environmentId) ?? null
      : undefined;
  const threadByMatchKey = new Map(
    search.matches.length === 0
      ? []
      : candidates.map((thread) => [
          threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
          thread,
        ]),
  );
  const subjectOf = (key: string) => {
    const thread = threadByMatchKey.get(key);
    return thread
      ? threadSearchSubject(thread, projectTitleOf(thread), environmentLabelOf?.(thread))
      : undefined;
  };
  // oxlint-disable-next-line react/purity -- ranking by recency reads the clock when the matches change, and the compiler keeps the result until then
  const rankedAt = Date.now();
  const matchByKey = new Map(
    rankMessageMatches(
      search.matches,
      (match) => subjectOf(threadSearchMatchKey(match)),
      foldSearchQuery(query),
      rankedAt,
      { picks: false },
    ).map((match) => [threadSearchMatchKey(match), match] as const),
  );
  // Results that arrive late from another computer go below the ones already shown.
  const [shownOrder, setShownOrder] = useState<ShownOrder | null>(null);
  const order = nextShownOrder(
    shownOrder,
    search.query,
    [...matchByKey.keys()],
    Number.POSITIVE_INFINITY,
    {
      locked: search.isSettled,
      canLead: (key) =>
        canLeadThreadList({
          match: matchByKey.get(key),
          subject: subjectOf(key),
          openThreadKey: list.activeRowKey,
          query: search.query,
          now: rankedAt,
        }),
    },
  );
  if (order !== shownOrder) setShownOrder(order);
  const leadKey = leadFor(order, query);
  const found = searchThreadList(
    candidates,
    query,
    new Map(order.keys.map((key) => [key, { leads: key === leadKey }])),
    undefined,
    {
      projectTitleOf,
      ...(environmentLabelOf === undefined ? {} : { environmentLabelOf }),
      titleLimit: 50,
    },
  );
  const archivedMatches = new Map(
    archivedSearch.matches.map((match) => [threadSearchMatchKey(match), match] as const),
  );
  const archivedByTitle: ChatSearchResult[] = [];
  const archivedByMessage: ChatSearchResult[] = [];
  for (const thread of searching ? archived.chats : []) {
    const title = `${shownChatTitle(thread.title, ticketNames)} ${thread.title}`;
    if (threadTitleMatchesQuery(title, query)) {
      archivedByTitle.push({ thread, match: null, place: "archived" });
      continue;
    }
    const match = archivedMatches.get(
      threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
    );
    if (match) archivedByMessage.push({ thread, match, place: "archived" });
  }
  const foundInMessages = new Set(found.contentMatches.map(chatKeyOf));
  const settled = new Set(list.partition.settledThreads.map(chatKeyOf));
  const snoozed = new Set(list.partition.snoozedThreads.map(chatKeyOf));
  const results: ReadonlyArray<ChatSearchResult> = [
    ...found.results.map((candidate): ChatSearchResult => {
      const key = chatKeyOf(candidate);
      return {
        thread: original.get(key) ?? candidate,
        match: foundInMessages.has(key)
          ? (matchByKey.get(
              threadSearchMatchKey({
                environmentId: candidate.environmentId,
                threadId: candidate.id,
              }),
            ) ?? null)
          : null,
        place:
          settled.has(key) || candidate.settledOverride === "settled"
            ? "settled"
            : snoozed.has(key)
              ? "snoozed"
              : null,
      };
    }),
    ...(searching
      ? [...archivedByTitle, ...archivedByMessage].slice(0, ARCHIVED_RESULT_LIMIT)
      : []),
  ];
  return {
    searching,
    results,
    isPending: search.isPending || archivedSearch.isPending,
    failed: search.failed,
    /** The words the shown message matches were found for. */
    matchedQuery: search.query,
  };
}
export type ChatListSearch = ReturnType<typeof useChatListSearch>;

/** The highlighted result and what the keys in the search field do. */
export function useChatSearchKeys(input: {
  readonly query: string;
  readonly setQuery: (query: string) => void;
  readonly search: ChatListSearch;
  readonly onPick: (result: ChatSearchResult, place: GalaxyOpenPlace) => void;
}) {
  const { query, setQuery, search } = input;
  const recent = useSearchQueryHistoryStore((state) => state.queries);
  const [focused, setFocused] = useState(false);
  const [highlight, setHighlight] = useState<string | null>(null);
  const showRecent = focused && !search.searching && recent.length > 0;
  const keys = showRecent
    ? recent
    : search.searching
      ? search.results.map(({ thread }) => chatKeyOf(thread))
      : [];
  const found = highlight === null ? -1 : keys.indexOf(highlight);
  // Enter opens the first result. An earlier search is only taken when it was picked.
  const activeIndex = showRecent ? found : keys.length === 0 ? -1 : Math.max(0, found);
  const change = (next: string) => {
    setQuery(next);
    setHighlight(null);
  };
  const pick = (result: ChatSearchResult, place: GalaxyOpenPlace) => {
    useSearchQueryHistoryStore.getState().remember(query);
    input.onPick(result, place);
    // The message that matched is found in the open chat too.
    if (result.match) {
      openThreadFindOnQuery(
        chatKeyOf(result.thread),
        findForMessageMatch(result.match, search.matchedQuery),
      );
    }
  };
  return {
    recent,
    showRecent,
    activeIndex,
    change,
    pick,
    setHighlight,
    clearRecent: () => useSearchQueryHistoryStore.getState().clear(),
    fieldProps: {
      onFocus: () => setFocused(true),
      onBlur: () => {
        setFocused(false);
        setHighlight(null);
      },
      onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape" && (search.searching || showRecent)) {
          event.preventDefault();
          event.stopPropagation();
          if (search.searching) {
            useSearchQueryHistoryStore.getState().remember(query);
            change("");
          } else event.currentTarget.blur();
          return;
        }
        if (keys.length === 0) return;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const step = event.key === "ArrowDown" ? 1 : -1;
          const from = activeIndex < 0 && step < 0 ? 0 : activeIndex;
          setHighlight(keys[(from + step + keys.length) % keys.length]!);
          return;
        }
        if (event.key !== "Enter" || activeIndex < 0) return;
        event.preventDefault();
        if (showRecent) {
          change(recent[activeIndex]!);
          return;
        }
        const result = search.results[activeIndex];
        if (result) pick(result, event.shiftKey ? "beside" : "here");
      },
    },
  };
}
export type ChatSearchKeys = ReturnType<typeof useChatSearchKeys>;

export const chatSearchResultId = (listId: string, index: number) => `${listId}-result-${index}`;

const scrollIntoView = (node: HTMLElement | null) => node?.scrollIntoView({ block: "nearest" });

/** What the search found, or the last searches while the field is empty. */
export function GalaxyChatListSearchResults({
  listId,
  query,
  search,
  keys,
  lookups,
  activeKey,
  ticketNames,
  onContextMenu,
}: {
  readonly listId: string;
  readonly query: string;
  readonly search: ChatListSearch;
  readonly keys: ChatSearchKeys;
  readonly lookups: ChatListScope["lookups"];
  readonly activeKey: string | null;
  readonly ticketNames: ReadonlyMap<string, string> | undefined;
  readonly onContextMenu: (
    threadRef: ScopedThreadRef,
    point: { readonly x: number; readonly y: number },
    source: ContextMenuSource,
  ) => void;
}) {
  const gt = useGT();
  if (keys.showRecent) {
    return (
      <div className="flex flex-col">
        <div id={listId} role="listbox" aria-label={gt`Last searches`} className="flex flex-col">
          {keys.recent.map((entry, index) => (
            <button
              key={entry}
              type="button"
              role="option"
              tabIndex={-1}
              id={chatSearchResultId(listId, index)}
              aria-selected={keys.activeIndex === index}
              className="flex h-8 cursor-pointer items-center gap-2 px-2.5 text-start text-sm text-(--ink-secondary) hover:bg-(--bg-surface-2) aria-selected:bg-(--bg-surface-2) aria-selected:text-(--ink-primary)"
              // The field keeps the focus, so the list does not close before the click lands.
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => keys.change(entry)}
            >
              <HistoryIcon className="size-3.5 shrink-0" aria-hidden />
              <span className="min-w-0 truncate" dir={textDirection(entry) ?? "auto"}>
                {entry}
              </span>
            </button>
          ))}
        </div>
        <button
          type="button"
          tabIndex={-1}
          className="mt-1 h-8 cursor-pointer self-start px-2.5 text-xs text-(--ink-muted) hover:text-(--ink-primary)"
          onPointerDown={(event) => event.preventDefault()}
          onClick={keys.clearRecent}
        >
          {gt`Clear last searches`}
        </button>
      </div>
    );
  }
  if (search.results.length === 0) {
    return (
      <p role="status" className="px-3 py-6 text-center text-xs text-(--ink-secondary)">
        {search.isPending
          ? gt`Searching messages…`
          : search.failed
            ? gt`The messages could not be searched`
            : gt`No chats found`}
      </p>
    );
  }
  const places = {
    settled: gt`Settled`,
    archived: gt`Archived`,
    snoozed: gt`Snoozed`,
  };
  return (
    <>
      <div
        id={listId}
        role="listbox"
        aria-label={gt`Chats found`}
        data-galaxy-chat-results=""
        className="flex flex-col"
      >
        {search.results.map((result, index) => {
          const { thread, match, place } = result;
          const key = chatKeyOf(thread);
          const highlighted = keys.activeIndex === index;
          const title = shownChatTitle(thread.title, ticketNames).trim() || gt`Untitled chat`;
          return (
            <button
              key={key}
              ref={highlighted ? scrollIntoView : undefined}
              type="button"
              role="option"
              tabIndex={-1}
              id={chatSearchResultId(listId, index)}
              aria-selected={highlighted}
              data-galaxy-chat-result={key}
              data-chat-active={activeKey === key ? "" : undefined}
              // oxlint-disable-next-line shadcn/no-unknown-classes -- styled in ./GalaxyChatList.css
              className="galaxy-chat-result"
              onPointerDown={(event) => event.preventDefault()}
              onClick={(event) => keys.pick(result, event.shiftKey ? "beside" : "here")}
              onAuxClick={(event) => {
                if (event.button === 1) keys.pick(result, "beside");
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                onContextMenu(
                  scopeThreadRef(thread.environmentId, thread.id),
                  { x: event.clientX, y: event.clientY },
                  contextMenuSourceOf(event),
                );
              }}
            >
              <span className="flex min-w-0 items-center gap-2">
                <SidebarProviderStack
                  thread={thread}
                  providerEntryByInstanceId={
                    lookups.providerEntriesByEnvironment.get(thread.environmentId) ?? NO_PROVIDERS
                  }
                />
                <span
                  className="min-w-0 flex-1 truncate text-start text-sm font-medium"
                  dir={textDirection(title) ?? "auto"}
                >
                  {title}
                </span>
                {place === "archived" ? null : (
                  <ThreadSearchPullRequestNumber
                    thread={thread}
                    query={query}
                    settled={place === "settled"}
                  />
                )}
                <span className="shrink-0 text-xs text-(--ink-muted) tabular-nums">
                  {place ? (
                    places[place]
                  ) : (
                    <RelativeTimeLabel timestamp={thread.latestUserMessageAt ?? thread.updatedAt} />
                  )}
                </span>
              </span>
              {match ? (
                <ThreadSearchMatchExcerpt match={{ ...match, query: search.matchedQuery }} />
              ) : null}
            </button>
          );
        })}
      </div>
      {search.isPending ? (
        <p role="status" className="px-3 py-2 text-xs text-(--ink-muted)">
          {gt`Searching messages…`}
        </p>
      ) : null}
    </>
  );
}
