import { useState } from "react";

import { useGalaxyBoardAddress } from "../../state/galaxy";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

/** One ticket of the board, as its list names it. */
export interface GalaxyTicketEntry {
  readonly id: string;
  readonly name: string;
}

export interface GalaxyTicket {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly doneWhen: string;
}

const TICKET_TEXT_MAX_LENGTH = 40_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
const textOf = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** The tickets a reply lists, newest first. The board numbers them upwards. */
export function parseTicketList(reply: unknown): ReadonlyArray<GalaxyTicketEntry> | null {
  if (!isRecord(reply) || !Array.isArray(reply.tickets)) return null;
  return reply.tickets
    .flatMap((ticket) => {
      const id = isRecord(ticket) ? textOf(ticket.id) : "";
      return id === "" ? [] : [{ id, name: textOf(ticket.name) || id }];
    })
    .toReversed();
}

export function parseTicket(reply: unknown): GalaxyTicket | null {
  if (!isRecord(reply) || !isRecord(reply.ticket)) return null;
  const { ticket } = reply;
  const id = textOf(ticket.id);
  if (id === "") return null;
  return {
    id,
    title: textOf(ticket.title) || id,
    body: textOf(ticket.body),
    doneWhen: textOf(ticket.done_when),
  };
}

/** The tickets of every sprint that is in progress. A sprint names groups too, which match no chat. */
export function parseSprintTickets(reply: unknown): ReadonlySet<string> | null {
  if (!isRecord(reply) || !Array.isArray(reply.sprints)) return null;
  const history = isRecord(reply.history) ? reply.history.sprints : null;
  const tickets = new Set<string>();
  for (const sprint of reply.sprints) {
    if (!isRecord(sprint) || sprint.state !== "active") continue;
    const past = isRecord(history) ? history[String(sprint.id)] : null;
    // Each ticket is a row that starts with its number.
    const rows = isRecord(past) && Array.isArray(past.tickets) ? past.tickets : [];
    const items = Array.isArray(sprint.items) ? sprint.items : [];
    for (const id of [...items, ...rows.map((row) => (Array.isArray(row) ? row[0] : null))]) {
      if (typeof id === "string") tickets.add(id);
    }
  }
  return tickets;
}

/** Matches the words of `query` in any order, in the number or the name. */
export function searchTickets(
  tickets: ReadonlyArray<GalaxyTicketEntry>,
  query: string,
  limit: number,
): ReadonlyArray<GalaxyTicketEntry> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found: GalaxyTicketEntry[] = [];
  for (const ticket of tickets) {
    const text = `${ticket.id} ${ticket.name}`.toLowerCase();
    if (words.every((word) => text.includes(word))) found.push(ticket);
    if (found.length === limit) break;
  }
  return found;
}

/** The ticket as the first message carries it. `doneWhenLabel` is already in the reader's language. */
export function ticketMessage(ticket: GalaxyTicket, doneWhenLabel: string): string {
  return [
    ticket.title === ticket.id ? ticket.id : `${ticket.id}: ${ticket.title}`,
    ticket.body,
    ticket.doneWhen === "" ? "" : `${doneWhenLabel}\n${ticket.doneWhen}`,
  ]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, TICKET_TEXT_MAX_LENGTH);
}

export interface GalaxyTicketReader {
  readonly list: () => Promise<ReadonlyArray<GalaxyTicketEntry>>;
  readonly read: (id: string) => Promise<GalaxyTicket>;
  /** The tickets of the sprint in progress. */
  readonly sprint: () => Promise<ReadonlySet<string>>;
}

/**
 * Reads tickets through the board address the board's own frame uses. The server answers that
 * address by sending the reader to one that carries a pass, so later reads start from there.
 */
export function createTicketReader(address: string, request: typeof fetch): GalaxyTicketReader {
  let base: Promise<string> | null = null;
  const openBoard = async () => {
    const response = await request(address);
    if (!response.ok) throw new Error(`The board answered ${response.status}`);
    // Only the address was wanted.
    void response.body?.cancel().catch(() => undefined);
    return response.url;
  };
  const get = async (path: string): Promise<unknown> => {
    base ??= openBoard();
    const board = await base.catch((error: unknown) => {
      base = null;
      throw error;
    });
    const response = await request(new URL(path, board));
    if (!response.ok) throw new Error(`The board answered ${response.status}`);
    return response.json();
  };
  return {
    list: async () => {
      const tickets = parseTicketList(await get("api/todo-all"));
      if (tickets === null) throw new Error("The board sent no ticket list");
      return tickets;
    },
    read: async (id) => {
      const ticket = parseTicket(await get(`api/todo-show?id=${encodeURIComponent(id)}`));
      if (ticket === null) throw new Error("The board sent no ticket");
      return ticket;
    },
    sprint: async () => {
      const tickets = parseSprintTickets(await get("api/todo-sprint"));
      if (tickets === null) throw new Error("The board sent no sprints");
      return tickets;
    },
  };
}

/** Null until the board of `environmentId` can be reached. */
export function useTicketReader(environmentId: EnvironmentId) {
  const address = useGalaxyBoardAddress(environmentId);
  const [reader, setReader] = useState<GalaxyTicketReader | null>(null);
  if (reader === null && address.status === "ready") {
    setReader(
      createTicketReader(new URL(address.url, window.location.href).href, (input, init) =>
        fetch(input, init),
      ),
    );
  }
  return { reader, failed: address.status === "failed" };
}
