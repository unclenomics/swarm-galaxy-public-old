import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { filterSearchableThreads } from "@t3tools/client-runtime/state/thread-search";
import {
  sortPinnedThreadsByOrderKey,
  sortThreads,
} from "@t3tools/client-runtime/state/thread-sort";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { chatKeyOf, isRequestStatus, workerTicketOf } from "./GalaxyChatList.logic";
import { deriveThreadStatusKind } from "./GalaxyThreadList";

/** Which chats a layout that fills itself takes. */
export type GalaxyFill =
  | { readonly kind: "pinned" }
  | { readonly kind: "needs-you" }
  | { readonly kind: "sprint" }
  | { readonly kind: "ticket"; readonly ticket: string };

export interface FillSource {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly lastVisitedAt: Readonly<Record<string, string>>;
  /** The tickets of the sprint in progress. */
  readonly sprint?: ReadonlySet<string>;
}

const isAtWork = (thread: EnvironmentThreadShell) => {
  const kind = deriveThreadStatusKind(thread);
  return kind === "running" || kind === "waiting";
};

function chatsFor(fill: GalaxyFill, { threads, lastVisitedAt, sprint }: FillSource) {
  const chats = sortThreads(filterSearchableThreads(threads), "updated_at");
  switch (fill.kind) {
    case "pinned":
      return sortPinnedThreadsByOrderKey(chats.filter((thread) => thread.pinnedAt != null));
    case "needs-you":
      return chats.filter((thread) =>
        isRequestStatus(
          resolveThreadListRowStatus({
            ...thread,
            lastVisitedAt: resolveThreadLastVisitedAt(
              thread.lastVisitedAt,
              lastVisitedAt[chatKeyOf(thread)],
            ),
          }),
        ),
      );
    case "sprint":
      return chats.filter((thread) => {
        const ticket = workerTicketOf(thread.title);
        return ticket !== null && sprint?.has(ticket) === true && isAtWork(thread);
      });
    case "ticket":
      return (
        chats
          .filter((thread) => workerTicketOf(thread.title) === fill.ticket)
          // The worker that is on it now comes before the ones that were.
          .toSorted((a, b) => Number(isAtWork(b)) - Number(isAtWork(a)))
      );
  }
}

/** The chats that belong in a layout that fills itself, the most wanted first. */
export const fillChats = (fill: GalaxyFill, source: FillSource): ReadonlyArray<ScopedThreadRef> =>
  chatsFor(fill, source).map((thread) => scopeThreadRef(thread.environmentId, thread.id));

export interface TicketChats {
  readonly ticket: string;
  readonly name: string;
  readonly count: number;
}

/** Every ticket that has a chat, the one used last first. */
export function ticketsWithChats(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  names: ReadonlyMap<string, string>,
): ReadonlyArray<TicketChats> {
  const counts = new Map<string, number>();
  for (const thread of sortThreads(filterSearchableThreads(threads), "updated_at")) {
    const ticket = workerTicketOf(thread.title);
    if (ticket !== null) counts.set(ticket, (counts.get(ticket) ?? 0) + 1);
  }
  return [...counts].map(([ticket, count]) => ({
    ticket,
    name: names.get(ticket)?.trim() || ticket,
    count,
  }));
}
