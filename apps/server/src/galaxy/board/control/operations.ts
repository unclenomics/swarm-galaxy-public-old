import type { DatabaseSync } from "node:sqlite";
import type { Room } from "../../../../../../packages/contracts/src/galaxy/board/control/index.ts";
import { transition } from "../../../../../../packages/contracts/src/galaxy/board/control/transition.ts";
import type { BoardMutation } from "../writer.ts";

// The isolated authority owns the simulation. No command starts a process or contacts a peer.
export function initializeRoom(db: DatabaseSync, room: Room) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS control_room (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL)",
  );
  db.prepare("INSERT OR IGNORE INTO control_room VALUES (1,?)").run(JSON.stringify(room));
}
export function readRoom(db: DatabaseSync): Room {
  const row = db.prepare("SELECT body FROM control_room WHERE id=1").get();
  if (!row) throw Error("Room unavailable");
  return JSON.parse(String(row.body));
}
function apply(db: DatabaseSync, operation: string, input: unknown) {
  const { room, ticket, text } = transition(readRoom(db), operation, input);
  db.prepare("UPDATE control_room SET body=? WHERE id=1").run(JSON.stringify(room));
  return { ticket, text };
}
export default [
  "pause",
  "resume",
  "launch",
  "launch-auto",
  "quickstart",
  "slot-types",
  "gravity",
].map((operation) => ({
  feature: "control",
  operation,
  apply: (db, input) => apply(db, operation, input),
})) satisfies BoardMutation[];
