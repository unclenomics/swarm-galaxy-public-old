import { BoardShell } from "../board/BoardShell";
import type { BoardSnapshot } from "@t3tools/contracts/galaxy/boardLink";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { observeBoard } from "./observeBoard";

export interface BoardControls {
  readonly paused: boolean;
  readonly onRetry: () => void;
  readonly onOpenSettings: () => void;
  readonly onSwitchToChat: () => void;
  readonly canSwitchToChat: boolean;
  readonly onTicketNames: (names: ReadonlyMap<string, string>) => void;
}

export function BoardScreen({
  title,
  read,
  paused,
  onRetry,
  onOpenSettings,
  onSwitchToChat,
  canSwitchToChat,
  onTicketNames,
}: BoardControls & {
  readonly title: string;
  readonly read: (signal: AbortSignal) => Promise<BoardSnapshot>;
}) {
  const gt = useGT();
  const action =
    "min-h-11 rounded-md border px-3 text-sm font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring";
  const [board, setBoard] = useState<BoardSnapshot | null>();
  const [query, setQuery] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to the paired authority only while visible
  useEffect(() => {
    if (paused) return;
    return observeBoard(read, (snapshot) => {
      setBoard(snapshot);
      onTicketNames(new Map(snapshot?.tickets.map((row) => [row.id, row.name])));
    });
  }, [paused, read, onTicketNames]);

  const term = query.trim().toLowerCase();
  const tickets = board?.tickets
    .filter((row) =>
      (row.id + " " + row.name + " " + row.ticket_state).toLowerCase().includes(term),
    )
    .toReversed();
  return (
    <section
      aria-label={gt`Linked board`}
      className="flex h-full flex-col gap-4 overflow-auto bg-background p-4 text-foreground sm:p-6"
    >
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-lg font-semibold">{title}</h1>
        <span role="status" className="text-sm">
          {board === undefined
            ? gt`Connecting…`
            : board === null
              ? gt`Disconnected · Retrying…`
              : gt`Connected · Read only`}
        </span>
        {board === null && (
          <button type="button" className={action} onClick={onRetry}>{gt`Retry now`}</button>
        )}
        {canSwitchToChat && (
          <button type="button" className={action} onClick={onSwitchToChat}>{gt`Chat`}</button>
        )}
        <button type="button" className={action} onClick={onOpenSettings}>{gt`Settings`}</button>
      </header>
      {board === null && (
        <p>{gt`Check the paired computer in Settings. Tickets will return when the connection recovers.`}</p>
      )}
      {board && tickets && (
        <BoardShell snapshot={board}>
          <input
            type="search"
            aria-label={gt`Search tickets`}
            placeholder={gt`Search by ticket, title or status`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="min-h-11 w-full rounded-md border bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring"
          />
          <ol className="divide-y rounded-lg border">
            {tickets.slice(0, 100).map((row) => (
              <li
                key={row.id}
                className="flex flex-wrap items-baseline gap-x-4 gap-y-1 p-3 text-sm"
              >
                <span className="w-28 font-mono text-muted-foreground">{row.id}</span>
                <span className="min-w-40 flex-1 break-words">{row.name}</span>
                <span className="font-medium">{row.ticket_state}</span>
              </li>
            ))}
          </ol>
          {!tickets.length && <p>{gt`No tickets found`}</p>}
          {tickets.length > 100 && (
            <p>{gt`Showing the first 100 matches. Search to narrow the list.`}</p>
          )}
        </BoardShell>
      )}
    </section>
  );
}
