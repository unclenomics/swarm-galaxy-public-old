import { describe, expect, it } from "vite-plus/test";

import {
  createTicketReader,
  parseSprintTickets,
  parseTicket,
  parseTicketList,
  searchTickets,
  ticketMessage,
} from "./galaxyTicketReader";

const LIST = {
  ok: true,
  tickets: [
    { id: "AB-1", name: "First thing", st: "open" },
    { id: "AB-2", name: "" },
    { name: "No number" },
    null,
  ],
};

describe("ticket list", () => {
  it("lists the newest first and names a nameless ticket by its number", () => {
    expect(parseTicketList(LIST)).toEqual([
      { id: "AB-2", name: "AB-2" },
      { id: "AB-1", name: "First thing" },
    ]);
  });

  it("refuses a reply that is no list", () => {
    expect(parseTicketList({ ok: false })).toBeNull();
    expect(parseTicketList("busy")).toBeNull();
  });

  it("finds words in any order, in the number or the name", () => {
    const tickets = parseTicketList(LIST) ?? [];
    expect(searchTickets(tickets, "thing ab-1", 10).map(({ id }) => id)).toEqual(["AB-1"]);
    expect(searchTickets(tickets, "", 1).map(({ id }) => id)).toEqual(["AB-2"]);
    expect(searchTickets(tickets, "nowhere", 10)).toEqual([]);
  });
});

describe("ticketMessage", () => {
  it("carries the number, the title, the text and when it is done", () => {
    const ticket = parseTicket({
      ok: true,
      kind: "ticket",
      ticket: { id: "AB-1", title: "First thing", body: "Do it.\n", done_when: "It is done." },
    });
    expect(ticket && ticketMessage(ticket, "Done when:")).toBe(
      "AB-1: First thing\n\nDo it.\n\nDone when:\nIt is done.",
    );
  });

  it("leaves out what the ticket does not have", () => {
    const ticket = parseTicket({ ticket: { id: "AB-1" } });
    expect(ticket && ticketMessage(ticket, "Done when:")).toBe("AB-1");
  });

  it("refuses a group, which has no ticket", () => {
    expect(parseTicket({ ok: true, kind: "group", group: {} })).toBeNull();
  });
});

describe("parseSprintTickets", () => {
  it("takes the tickets of the sprint in progress, finished ones too", () => {
    const tickets = parseSprintTickets({
      ok: true,
      sprints: [
        { id: 1, state: "active", items: ["AB-1", "AB"] },
        { id: 2, state: "planned", items: ["AB-9"] },
      ],
      history: { sprints: { 1: { tickets: [["AB-2", "AB"]] }, 2: { tickets: [["AB-8"]] } } },
    });
    expect([...tickets!].toSorted()).toEqual(["AB", "AB-1", "AB-2"]);
  });

  it("has none without a sprint in progress, and refuses another reply", () => {
    expect(parseSprintTickets({ sprints: [{ id: 1, state: "active" }, 4] })?.size).toBe(0);
    expect(parseSprintTickets({ ok: false })).toBeNull();
  });
});

describe("createTicketReader", () => {
  const answer = (url: string, body: unknown) => {
    const response = new Response(JSON.stringify(body));
    Object.defineProperty(response, "url", { value: url });
    return response;
  };

  it("reads from the address the board sends it to, opening the board once", async () => {
    const asked: string[] = [];
    const reader = createTicketReader("https://t3.test/board/?embed=t3", async (input) => {
      const url = String(input);
      asked.push(url);
      return url.includes("todo-all")
        ? answer(url, LIST)
        : url.includes("todo-show")
          ? answer(url, { ticket: { id: "AB-1", title: "First thing" } })
          : answer("https://t3.test/board/pass/?embed=t3", {});
    });
    expect(await reader.list()).toHaveLength(2);
    expect((await reader.read("AB-1")).title).toBe("First thing");
    expect(asked).toEqual([
      "https://t3.test/board/?embed=t3",
      "https://t3.test/board/pass/api/todo-all",
      "https://t3.test/board/pass/api/todo-show?id=AB-1",
    ]);
  });

  it("opens the board again after it could not be reached", async () => {
    let up = false;
    const reader = createTicketReader("https://t3.test/board/", async (input) => {
      if (!up) return new Response("", { status: 502 });
      return answer(String(input), LIST);
    });
    await expect(reader.list()).rejects.toThrow("502");
    up = true;
    expect(await reader.list()).toHaveLength(2);
  });
});
