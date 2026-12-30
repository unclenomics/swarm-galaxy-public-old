import type { DatabaseSync } from "node:sqlite";
import type { BoardMutation, BoardSession } from "../writer.ts";
import {
  apply,
  initial,
  names,
  type State,
} from "../../../../../../packages/contracts/src/galaxy/board/operations/index.ts";

function load(db: DatabaseSync, actor: string): State {
  const row = db.prepare("SELECT body FROM ops_preview WHERE actor=?").get(actor);
  return row ? JSON.parse(String(row.body)) : initial();
}
export function inspect(db: DatabaseSync, session: BoardSession) {
  if (
    session.authority !== true ||
    session.paired !== true ||
    !session.actor ||
    !session.grants.has("operations/read")
  )
    throw Error("Access denied");
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='ops_preview'").get()
    ? load(db, session.actor)
    : initial();
}
// Only the paired writer may change an actor's sandbox. There is no external executor.
export default names.map((operation): BoardMutation => ({
  feature: "operations",
  operation,
  apply(db, input, actor) {
    db.exec("CREATE TABLE IF NOT EXISTS ops_preview(actor TEXT PRIMARY KEY,body TEXT NOT NULL)");
    const next = apply(load(db, actor), operation, input);
    db.prepare("INSERT OR REPLACE INTO ops_preview VALUES(?,?)").run(actor, JSON.stringify(next));
    return { ticket: "", text: next.audit[0]! };
  },
}));
