import type * as NodeSqlite from "node:sqlite";
import type { BoardMutation, BoardSession } from "../writer.ts";
import {
  posts,
  simulate,
  summary,
  type Fleet,
  type Request,
} from "../../../../../../packages/contracts/src/galaxy/board/providers/index.ts";
import { transition } from "../../../../../../packages/contracts/src/galaxy/board/providers/transition.ts";

export function initializeProviders(db: NodeSqlite.DatabaseSync, state: Fleet) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS board_providers(id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL)",
  );
  db.prepare("INSERT OR IGNORE INTO board_providers VALUES(1,?)").run(JSON.stringify(state));
}
function read(db: NodeSqlite.DatabaseSync): Fleet {
  const row = db.prepare("SELECT body FROM board_providers WHERE id=1").get();
  if (!row) throw Error("Providers unavailable");
  return JSON.parse(String(row.body));
}
export function inspect(
  db: NodeSqlite.DatabaseSync,
  session: BoardSession,
  path: string,
  query?: Request,
) {
  if (
    !session.authority ||
    !session.paired ||
    !session.actor ||
    !session.grants.has("providers/read")
  )
    throw Error("Access denied");
  const f = read(db);
  switch (path) {
    case "/api/model-context":
      return f.machines.map(({ id, context, detected }) => ({ id, context, detected }));
    case "/api/models":
      return { revision: f.revision, models: f.models, tickets: f.tickets };
    case "/api/models/simulate":
      if (!query) throw Error("Missing simulation");
      return simulate(f, query);
    case "/api/providers/health":
      return summary(f);
    case "/api/providers/appearance":
      return f.accounts.map(({ id, color }) => ({ id, color }));
    case "/api/providers/link":
      return f.accounts.map(({ id, owner, allowed, linked, verified, shared }) => ({
        id,
        owner,
        allowed,
        linked,
        verified,
        shared,
      }));
    case "/api/providers/power":
      return f.accounts.map(({ id, enabled, remaining, floor }) => ({
        id,
        enabled,
        remaining,
        floor,
      }));
    case "/api/spend":
      return { synced: f.synced, machines: f.machines, history: f.history };
    default:
      throw Error("Unknown provider route");
  }
}
export function command(path: string, input: unknown, requestId: string) {
  if (!Object.hasOwn(posts, path)) throw Error("Unknown provider route");
  return { feature: "providers", operation: posts[path as keyof typeof posts], input, requestId };
}
export default Object.values(posts).map((operation) => ({
  feature: "providers",
  operation,
  apply(db, input) {
    const state = transition(read(db), operation, input);
    db.prepare("UPDATE board_providers SET body=? WHERE id=1").run(JSON.stringify(state));
    return { ticket: "providers", text: "Provider settings updated" };
  },
})) satisfies BoardMutation[];
