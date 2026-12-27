import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { sortThreads } from "@t3tools/client-runtime/state/thread-sort";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SidebarThreadSortOrder } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import {
  ArrowDownWideNarrowIcon,
  ChevronDownIcon,
  CircleHelpIcon,
  LayersIcon,
  PlusIcon,
  SearchIcon,
} from "lucide-react";
import { type KeyboardEvent, useId, useRef, useState } from "react";

import { useThreadActions } from "../../hooks/useThreadActions";
import { useServerConfigEnvironmentIds } from "../../state/entities";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../../state/olderSettledShelf";
import { cn } from "../../lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export type GalaxyThreadStatusKind = "running" | "waiting" | "error" | "idle";

export interface GalaxyThreadStatusSummary {
  readonly running: number;
  readonly waiting: number;
  readonly error: number;
  readonly idle: number;
}

export interface GalaxyThreadEnvironmentLabel {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

const RUNNING_STATUSES = new Set(["preparing", "queued", "starting", "running"]);
const ERROR_STATUSES = new Set(["failed", "error"]);

/** Maps a thread shell's runtime state to a compact status dot category. */
export function deriveThreadStatusKind(
  thread: Pick<EnvironmentThreadShell, "hasPendingApprovals" | "hasPendingUserInput" | "source">,
): GalaxyThreadStatusKind {
  if (
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.source.pendingRuntimeRequest !== null ||
    thread.source.status === "waiting"
  ) {
    return "waiting";
  }
  if (RUNNING_STATUSES.has(thread.source.status)) {
    return "running";
  }
  if (ERROR_STATUSES.has(thread.source.status)) {
    return "error";
  }
  return "idle";
}

/** Counts live status categories across unarchived threads for the compact status strip. */
export function summarizeGalaxyThreadStatuses(
  threads: ReadonlyArray<
    Pick<EnvironmentThreadShell, "hasPendingApprovals" | "hasPendingUserInput" | "source"> & {
      readonly archivedAt?: EnvironmentThreadShell["archivedAt"];
    }
  >,
): GalaxyThreadStatusSummary {
  let running = 0;
  let waiting = 0;
  let error = 0;
  let idle = 0;

  for (const thread of threads) {
    if (thread.archivedAt != null) continue;
    switch (deriveThreadStatusKind(thread)) {
      case "running":
        running += 1;
        break;
      case "waiting":
        waiting += 1;
        break;
      case "error":
        error += 1;
        break;
      case "idle":
        idle += 1;
        break;
    }
  }

  return { running, waiting, error, idle };
}

/** Formats an ISO timestamp from `EnvironmentThreadShell.updatedAt` as a compact relative age. */
export function formatRelativeThreadTimestamp(
  isoTimestamp: string | null | undefined,
  nowMs: number = Date.now(),
): string | null {
  if (!isoTimestamp) return null;
  const parsed = Date.parse(isoTimestamp);
  if (!Number.isFinite(parsed)) return null;
  const diffSeconds = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSeconds < 60) return "now";
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) return `${diffMinutes}m`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return `${diffDays}d`;
  if (diffDays < 30) return `${Math.floor(diffDays / 7)}w`;
  if (diffDays < 365) return `${Math.floor(diffDays / 30)}mo`;
  return `${Math.floor(diffDays / 365)}y`;
}

export function galaxyThreadKeyOf(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "id">,
): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

export function formatGalaxyThreadLabel(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "title">,
  environments: ReadonlyArray<GalaxyThreadEnvironmentLabel>,
): string {
  const title = thread.title.trim() || "Untitled chat";
  if (environments.length <= 1) return title;
  const server = environments.find((entry) => entry.environmentId === thread.environmentId);
  return server ? `${title} · ${server.label}` : title;
}

export type GalaxyThreadView = "working" | "finished" | "settled" | "hidden";

const FINISHED_STATUSES = new Set<string>([
  "completed",
  "failed",
  "error",
  "interrupted",
  "cancelled",
  "rolled_back",
]);

function hasGalaxyThreadWork(thread: EnvironmentThreadShell): boolean {
  const status = deriveThreadStatusKind(thread);
  return (
    status === "running" ||
    status === "waiting" ||
    Boolean(
      thread.pendingBackgroundTasks?.length ||
      thread.hasActionableProposedPlan ||
      thread.limitRecovery?.autoResume ||
      thread.pullRequests?.some((pullRequest) => pullRequest.watch != null),
    )
  );
}

export function galaxyThreadViewOf(
  thread: EnvironmentThreadShell,
  hiddenThreads: ReadonlySet<string>,
): GalaxyThreadView {
  if (hasGalaxyThreadWork(thread)) return "working";
  if (thread.settledOverride === "settled") return "settled";
  if (hiddenThreads.has(galaxyThreadKeyOf(thread))) return "hidden";
  if (
    thread.settledOverride === "active" ||
    thread.pinnedAt != null ||
    thread.pullRequests?.some((pullRequest) => pullRequest.snapshot?.state === "open")
  )
    return "working";
  return FINISHED_STATUSES.has(thread.source.status) ? "finished" : "working";
}

/** Filters unarchived threads by query and orders them using the user's thread sort order. */
export function filterAndSortGalaxyThreads<T extends EnvironmentThreadShell>(
  threads: ReadonlyArray<T>,
  query: string,
  sortOrder: SidebarThreadSortOrder = "updated_at",
): ReadonlyArray<T> {
  const trimmed = query.trim().toLowerCase();
  const active = threads.filter((thread) => thread.archivedAt === null);
  const filtered =
    trimmed.length === 0
      ? active
      : active.filter((thread) => {
          const haystack = [
            thread.title,
            thread.id,
            thread.branch ?? "",
            thread.source.latestVisibleMessage?.text ?? "",
          ]
            .join(" ")
            .toLowerCase();
          return haystack.includes(trimmed);
        });
  return sortThreads(filtered, sortOrder);
}

const LED_GLOW_STYLE: Record<GalaxyThreadStatusKind, { readonly boxShadow?: string }> = {
  running: { boxShadow: "0 0 6px var(--good-65)" },
  waiting: { boxShadow: "0 0 5px var(--accent-65)" },
  error: { boxShadow: "0 0 6px var(--alarm-65)" },
  idle: {},
};

const GE_BEVEL_STYLE = {
  boxShadow: "inset 0 1px 0 color-mix(in srgb, var(--ink-primary) 7%, transparent)",
} as const;

export function ThreadStatusDot({
  status,
  className,
}: {
  readonly status: GalaxyThreadStatusKind;
  readonly className?: string;
}) {
  return (
    <span
      aria-label={status}
      data-thread-status={status}
      style={LED_GLOW_STYLE[status]}
      className={cn(
        "inline-block size-2 shrink-0 rounded-xs",
        status === "running" && "animate-pulse bg-(--good-65)",
        status === "waiting" && "bg-(--accent-65)",
        status === "error" && "bg-(--alarm-65)",
        status === "idle" && "bg-(--line-strong)",
        className,
      )}
    />
  );
}

export interface GalaxyThreadListProps {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly environments: ReadonlyArray<GalaxyThreadEnvironmentLabel>;
  readonly selectedThreadKey: string | null;
  readonly isDraftSelected: boolean;
  readonly sortOrder: SidebarThreadSortOrder;
  readonly visible: boolean;
  readonly hiddenThreads: ReadonlySet<string>;
  readonly onSetHidden: (key: string, hidden: boolean) => void;
  readonly onSelectThread: (threadKey: string) => void;
  readonly onNewChat: () => void;
  readonly onClose: () => void;
}

const SHELF_PAGE_SIZE = 30;
const CONTROL_CLASS =
  "min-h-8 w-full min-w-0 rounded-xs border border-(--line-default) bg-(--bg-well) px-1.5 text-xs text-(--ink-primary) focus-visible:outline-2 focus-visible:outline-(--accent-65)";
const ACTION_CLASS =
  "min-h-8 min-w-12 cursor-pointer rounded-xs px-1.5 text-xs text-(--ink-secondary) hover:bg-(--accent-15) hover:text-(--ink-primary) focus-visible:outline-2 focus-visible:outline-(--accent-65) disabled:opacity-60";
const FILTER_CLASS =
  "inline-flex min-h-8 grow cursor-pointer items-center justify-center rounded-xs border border-transparent px-1 text-xs font-medium text-(--ink-secondary) hover:bg-(--bg-surface-2) focus-visible:outline-2 focus-visible:outline-(--accent-65) aria-pressed:border-(--accent-45) aria-pressed:bg-(--accent-15) aria-pressed:text-(--accent-80) @2xl:grow-0 @2xl:px-3";
const SELECT_CLASS =
  "min-h-8 w-full cursor-pointer appearance-none rounded-xs bg-(--bg-deck) pr-5 pl-6 text-xs text-(--ink-secondary) hover:bg-(--bg-surface-2) focus-visible:outline-2 focus-visible:outline-(--accent-65)";

export function GalaxyThreadList({
  threads,
  environments,
  selectedThreadKey,
  isDraftSelected,
  sortOrder,
  visible,
  hiddenThreads,
  onSetHidden,
  onSelectThread,
  onNewChat,
  onClose,
}: GalaxyThreadListProps) {
  const gt = useGT();
  const { settleThread, unsettleThread } = useThreadActions();
  const serverConfigEnvironmentIds = useServerConfigEnvironmentIds();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<GalaxyThreadView[]>([]);
  const [showHelp, setShowHelp] = useState(false);
  const helpId = useId();
  const [sort, setSort] = useState(sortOrder);
  const [groupBy, setGroupBy] = useState<"none" | "group" | "environment">("none");
  const [settledOpened, setSettledOpened] = useState(false);
  const [settledLimit, setSettledLimit] = useState(SHELF_PAGE_SIZE);
  const [searchAllSettled, setSearchAllSettled] = useState(false);
  // Hidden is an opt-in so hiding a chat removes it from the default list.
  const all = filters.length === 0;
  const showSettled = all || filters.includes("settled");
  const settledQuery = showSettled && query.trim().length > 0;
  const readingOlder = visible && settledQuery && searchAllSettled;
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const shelf = useOlderSettledShelf({
    scopes: [...serverConfigEnvironmentIds].map((environmentId) => ({
      environmentId,
      projectIds: null,
    })),
    expanded: settledOpened,
    // One page at a time, using the existing cursor and retry logic. No extra reads
    // while typing, in other views or after the user stops the search.
    visibleCount: readingOlder
      ? threads.length + 1
      : visible && showSettled && !settledQuery
        ? settledLimit
        : 0,
  });
  const listedSettled =
    settledOpened || (visible && showSettled)
      ? threads.filter((thread) => thread.settledOverride === "settled" && shelf.isListed(thread))
      : [];
  const olderFailed = useOlderSettledShelfGrowth(shelf, listedSettled);
  if (!visible) return null;

  const labels = {
    working: gt`Working`,
    finished: gt`Finished`,
    settled: gt`Settled`,
    hidden: gt`Hidden`,
  };
  // Limit only the older shelf. A page of settled chats must never push active work out of All.
  const capped = !query.trim() && listedSettled.length > settledLimit;
  const settledPage = new Set(
    capped ? sortThreads(listedSettled, sort).slice(0, settledLimit) : listedSettled,
  );
  const listed = threads.filter((thread) => {
    const view = galaxyThreadViewOf(thread, hiddenThreads);
    if (all ? view === "hidden" : !filters.includes(view)) return false;
    return view !== "settled" || settledPage.has(thread);
  });
  const visibleThreads = filterAndSortGalaxyThreads(listed, query, sort);
  const summary = filters.includes("working")
    ? summarizeGalaxyThreadStatuses(visibleThreads)
    : null;
  // Counts can lag arrivals and removals. Follow the same per-device cursors as shelf
  // growth, including the final empty read when the last page was exactly full.
  const sources = showSettled ? [...shelf.environments.values()] : [];
  const hasNextPage = sources.some(({ pages }) => pages.frontier !== null);
  // A cached snapshot with a cut but no page reader cannot prove a search is complete.
  const unavailable =
    sources.length === 0 ||
    sources.some(
      ({ older, pages }) => older !== null && pages.frontier === null && pages.reads.length === 0,
    );
  const moreSettled = showSettled && !settledQuery && (capped || hasNextPage);
  const canReadOlder = hasNextPage || shelf.loading || shelf.failed;
  const incompleteSearch = settledQuery && (canReadOlder || unavailable);

  const updateQuery = (value: string) => {
    setSearchAllSettled(false);
    setQuery(value);
    listRef.current?.scrollTo(0, 0);
  };

  const toggleFilter = (view: GalaxyThreadView | "all") => {
    if (view === "settled") setSettledOpened(true);
    setFilters(
      view === "all"
        ? []
        : filters.includes(view)
          ? filters.filter((item) => item !== view)
          : [...filters, view],
    );
    setSearchAllSettled(false);
    setError(null);
    listRef.current?.scrollTo(0, 0);
  };

  const sections = new Map<string, { label: string; threads: EnvironmentThreadShell[] }>();
  for (const thread of visibleThreads) {
    const group = groupBy === "group" ? thread.group : null;
    const environment = environments.find((entry) => entry.environmentId === thread.environmentId);
    const key =
      groupBy === "environment"
        ? thread.environmentId
        : group
          ? `${thread.environmentId}:${group.id}`
          : "";
    const label =
      groupBy === "environment"
        ? (environment?.label ?? gt`Unknown device`)
        : (group?.name ?? gt`Ungrouped`);
    const section = sections.get(key) ?? { label, threads: [] };
    if (!sections.has(key)) sections.set(key, section);
    section.threads.push(thread);
  }

  const focusThread = (position: "first" | "last" | "previous" | "next") => {
    const buttons = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>("[data-galaxy-open-thread]") ?? [],
    );
    if (buttons.length === 0) return;
    const current = buttons.findIndex((button) => button === button.ownerDocument.activeElement);
    const index =
      position === "first"
        ? 0
        : position === "last"
          ? buttons.length - 1
          : position === "next"
            ? (current + 1) % buttons.length
            : (current <= 0 ? buttons.length : current) - 1;
    buttons[index]?.focus();
  };

  const handleKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    const target = event.target as HTMLElement;
    if (event.key === "Escape" && target.tagName !== "SELECT") {
      event.preventDefault();
      event.stopPropagation();
      if (query) updateQuery("");
      else onClose();
    }
    const onSearch = target.matches("[data-galaxy-thread-search]");
    if (!onSearch && !target.matches("[data-galaxy-open-thread]")) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      focusThread(
        onSearch
          ? event.key === "ArrowDown"
            ? "first"
            : "last"
          : event.key === "ArrowDown"
            ? "next"
            : "previous",
      );
    }
    if (!onSearch && (event.key === "Home" || event.key === "End")) {
      event.preventDefault();
      focusThread(event.key === "Home" ? "first" : "last");
    }
  };

  const canManageThread = (thread: EnvironmentThreadShell) =>
    serverConfigEnvironmentIds.has(thread.environmentId);
  const changeSettlement = async (thread: EnvironmentThreadShell, restore: boolean) => {
    if (pendingKey !== null) return;
    searchRef.current?.focus();
    setPendingKey(galaxyThreadKeyOf(thread));
    setError(null);
    const failure = restore
      ? gt`Could not move this chat back. Try again.`
      : gt`Could not settle this chat. Try again.`;
    try {
      const target = scopeThreadRef(thread.environmentId, thread.id);
      const result = await (restore ? unsettleThread(target) : settleThread(target));
      if (result._tag !== "Success") setError(failure);
      else if (restore) {
        onSetHidden(galaxyThreadKeyOf(thread), false);
      }
    } catch {
      setError(failure);
    } finally {
      setPendingKey(null);
    }
  };

  return (
    <div
      className="@container flex min-h-0 flex-1 flex-col overflow-y-auto bg-(--bg-well) font-(family-name:--ge-font-ui) text-(--ink-primary)"
      data-galaxy-thread-list=""
      onKeyDown={handleKeys}
    >
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-(--line-strong) bg-(--bg-deck) p-2">
        <div className="flex items-center gap-2">
          <div className="relative flex min-w-0 flex-1 items-center">
            <SearchIcon
              aria-hidden="true"
              className="pointer-events-none absolute left-2 size-3.5 text-(--ink-muted)"
            />
            <input
              ref={searchRef}
              data-galaxy-thread-search=""
              type="search"
              value={query}
              onChange={(event) => updateQuery(event.target.value)}
              placeholder={gt`Search chats…`}
              aria-label={gt`Search chats`}
              className={cn(CONTROL_CLASS, "w-full pl-7")}
            />
          </div>
          <button
            type="button"
            onClick={onNewChat}
            aria-current={isDraftSelected ? "true" : undefined}
            data-galaxy-new-chat=""
            style={GE_BEVEL_STYLE}
            className={cn(
              ACTION_CLASS,
              "inline-flex shrink-0 items-center gap-1 border border-(--accent-65) bg-(--accent-65) px-2 font-semibold text-(--bg-void) hover:bg-(--accent-80) hover:text-(--bg-void)",
            )}
          >
            <PlusIcon aria-hidden="true" className="size-3.5" />
            {gt`New chat`}
          </button>
        </div>
        <div className="flex flex-col gap-1 @2xl:flex-row @2xl:items-center @2xl:justify-between">
          <div role="group" aria-label={gt`Show`} className="flex flex-wrap items-center gap-0.5">
            <button
              type="button"
              aria-pressed={all}
              onClick={() => toggleFilter("all")}
              className={FILTER_CLASS}
            >
              {gt`All`}
            </button>
            {(["working", "finished", "settled", "hidden"] as const).map((view) => (
              <button
                key={view}
                type="button"
                aria-pressed={filters.includes(view)}
                onClick={() => toggleFilter(view)}
                className={FILTER_CLASS}
              >
                {labels[view]}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1 text-(--ink-muted)">
            <label className="relative flex min-w-0 flex-[1.2] items-center @2xl:flex-none">
              <ArrowDownWideNarrowIcon
                aria-hidden="true"
                className="pointer-events-none absolute left-1 size-3.5"
              />
              <select
                aria-label={gt`Sort by`}
                className={SELECT_CLASS}
                value={sort}
                onChange={(event) => {
                  setSort(event.target.value as SidebarThreadSortOrder);
                  listRef.current?.scrollTo(0, 0);
                }}
              >
                <option value="updated_at">{gt`Last updated`}</option>
                <option value="created_at">{gt`Newest first`}</option>
              </select>
              <ChevronDownIcon
                aria-hidden="true"
                className="pointer-events-none absolute right-1 size-3"
              />
            </label>
            <label className="relative flex min-w-0 flex-1 items-center @2xl:flex-none">
              <LayersIcon
                aria-hidden="true"
                className="pointer-events-none absolute left-1 size-3.5"
              />
              <select
                aria-label={gt`Group by`}
                className={SELECT_CLASS}
                value={groupBy}
                onChange={(event) => {
                  setGroupBy(event.target.value as typeof groupBy);
                  listRef.current?.scrollTo(0, 0);
                }}
              >
                <option value="none">{gt`Group by`}</option>
                <option value="group">{gt`Chat group`}</option>
                <option value="environment">{gt`Device`}</option>
              </select>
              <ChevronDownIcon
                aria-hidden="true"
                className="pointer-events-none absolute right-1 size-3"
              />
            </label>
            <SharedTooltipTrigger
              label={gt`What do Settle and Hide do?`}
              render={
                <button
                  type="button"
                  className={cn(
                    ACTION_CLASS,
                    "inline-flex size-8 min-w-8 shrink-0 items-center justify-center aria-expanded:text-(--accent-65)",
                  )}
                  aria-label={gt`What do Settle and Hide do?`}
                  aria-expanded={showHelp}
                  aria-controls={helpId}
                  onClick={() => setShowHelp(!showHelp)}
                >
                  <CircleHelpIcon aria-hidden="true" className="size-4" />
                </button>
              }
            />
          </div>
        </div>
        {summary && (summary.running > 0 || summary.waiting > 0 || summary.error > 0) && (
          <div className="flex flex-wrap gap-2 text-xs text-(--ink-secondary)" aria-live="polite">
            {summary.running > 0 && <span>{gt`${{ count: summary.running }} running`}</span>}
            {summary.waiting > 0 && <span>{gt`${{ count: summary.waiting }} waiting`}</span>}
            {summary.error > 0 && <span>{gt`${{ count: summary.error }} failed`}</span>}
          </div>
        )}
        {settledQuery && (
          <div className="grid gap-1 text-xs text-(--ink-secondary)">
            <span role="status">
              {shelf.failed
                ? gt`Some older chats could not load. Results are incomplete.`
                : canReadOlder
                  ? readingOlder
                    ? gt`Looking through older settled chats…`
                    : gt`Results cover loaded chats only.`
                  : unavailable
                    ? gt`Some devices are unavailable. Results cover loaded chats only.`
                    : gt`Searched all settled titles and latest messages.`}
            </span>
            {canReadOlder && (
              <button
                type="button"
                data-galaxy-search-all-settled=""
                className={cn(ACTION_CLASS, "border border-(--line-default)")}
                onClick={() => {
                  setSettledOpened(true);
                  if (shelf.failed) {
                    setSearchAllSettled(true);
                    shelf.retry();
                  } else setSearchAllSettled(!readingOlder);
                }}
              >
                {shelf.failed
                  ? gt`Retry loading older chats`
                  : readingOlder
                    ? gt`Stop searching older chats`
                    : gt`Search all settled chats`}
              </button>
            )}
          </div>
        )}
        <div id={helpId} hidden={!showHelp} className="text-xs text-(--ink-muted)">
          <p className="mt-1">
            {gt`Settle puts a chat in Settled and keeps its messages. It clears its pin, snooze, automatic resume, and pull request watches. Choose Restore to bring it back to Working.`}
          </p>
          <p className="mt-1">
            {gt`Hide moves a chat to Hidden on this device. Choose Show again to make it visible.`}
          </p>
        </div>
        {error && (
          <p role="alert" className="text-xs text-(--alarm-65)">
            {error}
          </p>
        )}
      </div>

      <div ref={listRef} className="min-h-24 flex-1 overflow-y-auto p-2">
        {visibleThreads.length === 0 && !(showSettled && shelf.loading) && !incompleteSearch && (
          <p
            role="status"
            className="rounded-xs border border-(--line-default) bg-(--bg-surface) px-3 py-5 text-center text-xs text-(--ink-muted)"
          >
            {query.trim()
              ? gt`No chats in this view match your search.`
              : filters.length !== 1
                ? gt`No threads found`
                : filters[0] === "working"
                  ? gt`No chats in Working. Start a new chat or check Finished, Settled, or Hidden.`
                  : filters[0] === "finished"
                    ? gt`No finished chats.`
                    : filters[0] === "settled"
                      ? gt`No settled chats loaded.`
                      : gt`No hidden chats.`}
          </p>
        )}
        {[...sections].map(([sectionKey, section]) => (
          <div key={sectionKey} className="mb-2 last:mb-0">
            {groupBy !== "none" && (
              <h3 className="px-1.5 py-1.5 text-xs font-semibold text-(--ink-muted)">
                {section.label}
              </h3>
            )}
            <ul className="grid gap-1" aria-label={groupBy === "none" ? gt`Chats` : section.label}>
              {section.threads.map((thread) => {
                const key = galaxyThreadKeyOf(thread);
                const active = !isDraftSelected && key === selectedThreadKey;
                const preview = thread.source.latestVisibleMessage?.text?.trim() ?? "";
                const relativeUpdatedAt = formatRelativeThreadTimestamp(thread.updatedAt);
                const label = formatGalaxyThreadLabel(thread, environments);
                const status = deriveThreadStatusKind(thread);
                const statusLabel =
                  status === "running"
                    ? gt`Running`
                    : status === "waiting"
                      ? gt`Waiting`
                      : status === "error"
                        ? gt`Failed`
                        : gt`Idle`;
                const view = galaxyThreadViewOf(thread, hiddenThreads);
                const busy = hasGalaxyThreadWork(thread);
                const restore = view === "settled" || view === "finished";
                return (
                  <li
                    key={key}
                    className={cn(
                      "min-w-0 rounded-xs border border-l-2 bg-(--bg-surface)",
                      active
                        ? "border-(--accent-45) border-l-(--accent-65) bg-(--accent-15)"
                        : "border-(--line-subtle) border-l-transparent",
                    )}
                  >
                    <button
                      data-galaxy-open-thread=""
                      type="button"
                      aria-label={label}
                      aria-description={statusLabel}
                      aria-current={active ? "true" : undefined}
                      onClick={() => onSelectThread(key)}
                      className="flex w-full cursor-pointer items-start gap-2 rounded-xs p-2 text-left hover:bg-(--bg-surface-2) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--accent-65) aria-[current=true]:hover:bg-transparent"
                    >
                      <ThreadStatusDot status={status} className="mt-1" />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline justify-between gap-2">
                          <span
                            dir="auto"
                            className="truncate text-xs font-semibold text-(--ink-primary)"
                          >
                            {label}
                          </span>
                          {relativeUpdatedAt && (
                            <time
                              dateTime={thread.updatedAt}
                              className="shrink-0 text-2xs text-(--ink-muted)"
                            >
                              {relativeUpdatedAt}
                            </time>
                          )}
                        </span>
                        {preview && (
                          <span
                            dir="auto"
                            className="mt-0.5 block truncate text-2xs text-(--ink-muted)"
                          >
                            {preview}
                          </span>
                        )}
                      </span>
                    </button>
                    {!busy && (
                      <div className="flex flex-wrap items-center justify-end gap-0.5 px-1 pb-0.5">
                        <span className="mr-auto pl-1 text-2xs font-medium text-(--ink-muted)">
                          {labels[view]}
                        </span>
                        {restore && canManageThread(thread) && (
                          <button
                            type="button"
                            className={ACTION_CLASS}
                            disabled={pendingKey !== null}
                            aria-label={gt`Restore ${{ label }} to Working`}
                            onClick={() => void changeSettlement(thread, true)}
                          >
                            {gt`Restore`}
                          </button>
                        )}
                        {(view === "working" || view === "finished") && canManageThread(thread) && (
                          <button
                            type="button"
                            className={ACTION_CLASS}
                            disabled={pendingKey !== null}
                            aria-label={gt`Settle ${{ label }}`}
                            onClick={() => void changeSettlement(thread, false)}
                          >
                            {gt`Settle`}
                          </button>
                        )}
                        {view !== "settled" && (
                          <button
                            type="button"
                            className={ACTION_CLASS}
                            aria-label={
                              view === "hidden"
                                ? gt`Show ${{ label }} again`
                                : gt`Hide ${{ label }} on this device`
                            }
                            onClick={() => {
                              searchRef.current?.focus();
                              onSetHidden(key, view !== "hidden");
                            }}
                          >
                            {view === "hidden" ? gt`Show again` : gt`Hide`}
                          </button>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
        {showSettled && !settledQuery && (moreSettled || olderFailed || shelf.loading) && (
          <button
            type="button"
            className={cn(ACTION_CLASS, "mt-2 w-full border border-(--line-default)")}
            disabled={shelf.loading}
            onClick={() => {
              if (olderFailed) shelf.retry();
              else {
                setSettledOpened(true);
                setSettledLimit(
                  (limit) =>
                    limit + SHELF_PAGE_SIZE,
                );
              }
            }}
          >
            {shelf.loading
              ? gt`Loading older chats…`
              : olderFailed
                ? gt`Retry loading older chats`
                : gt`Show more settled chats`}
          </button>
        )}
      </div>
    </div>
  );
}
