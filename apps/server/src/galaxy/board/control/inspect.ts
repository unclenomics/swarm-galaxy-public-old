import type { DatabaseSync } from "node:sqlite";
import type { BoardSession } from "../writer.ts";
import { readRoom } from "./operations.ts";
import { candidates } from "../../../../../../packages/contracts/src/galaxy/board/control/index.ts";

type Query =
  | { view: "solar-systems" | "galaxy/solar-systems" | "pause" }
  | { view: "quickstart"; task: string }
  | { view: "slot-terminal"; seat: string; thread: string };

// Called by a trusted session adapter. Never accept a session or terminal URL from the view.
export function inspect(db: DatabaseSync, session: BoardSession, query: Query) {
  if (
    !session.authority ||
    !session.paired ||
    !session.actor ||
    !session.grants.has("control/read")
  )
    throw Error("Access denied");
  const room = readRoom(db);
  switch (query.view) {
    case "solar-systems":
    case "galaxy/solar-systems":
      return room;
    case "pause":
      return room.machines.flatMap((m) =>
        m.seats.flatMap((s) =>
          s.workers
            .filter((w) => w.paused)
            .map((w) => ({ seat: s.id, task: w.task, thread: w.thread })),
        ),
      );
    case "quickstart": {
      const job = room.jobs.find((j) => j.id === query.task);
      return {
        seats: job ? candidates(room, job).map((s) => s.id) : [],
        providers: room.providers.filter((p) => p.available),
      };
    }
    case "slot-terminal": {
      if (!session.grants.has("control/slot-terminal")) throw Error("Access denied");
      const worker = room.machines
        .filter((m) => m.online)
        .flatMap((m) => m.seats)
        .find((s) => s.id === query.seat)
        ?.workers.find((w) => w.thread === query.thread);
      return worker
        ? { state: "linked", text: worker.task + " · " + (worker.paused ? "Paused" : "Running") }
        : { state: "unlinked", text: "" };
    }
    default:
      throw Error("Unknown view");
  }
}
