import type { DatabaseSync } from "node:sqlite";
import type { BoardMutation, BoardSession } from "../writer.ts";
import type {
  Action,
  Entry,
} from "../../../../../../packages/contracts/src/galaxy/board/review/index.ts";

export function installReview(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS review_items(id TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS review_slots(machine TEXT, slot TEXT, job TEXT, PRIMARY KEY(machine,slot));
    CREATE TABLE IF NOT EXISTS review_requests(id TEXT, operation TEXT, PRIMARY KEY(id,operation));`);
}

export function saveEntry(db: DatabaseSync, entry: Entry) {
  db.prepare("INSERT OR REPLACE INTO review_items VALUES(?,?)").run(
    entry.id,
    JSON.stringify(entry),
  );
}
function read(body: unknown): Entry {
  return JSON.parse(String(body));
}
export function reviewIndex(db: DatabaseSync, session: BoardSession): Entry[] {
  authorize(session, "index");
  return db
    .prepare("SELECT body FROM review_items ORDER BY id")
    .all()
    .map((row) => read(row.body));
}
function authorize(session: BoardSession, grant: string) {
  if (
    session.paired !== true ||
    session.authority !== true ||
    !session.actor ||
    !session.grants.has("review/" + grant)
  )
    throw new Error("Access denied");
}
function current(db: DatabaseSync, id: string, version: number) {
  const row = db.prepare("SELECT body FROM review_items WHERE id=?").get(id);
  if (!row) throw new Error("Unavailable");
  const entry = read(row.body);
  if (entry.version !== version) throw new Error("Stale decision. Refresh the review.");
  return entry;
}
// The host supplies authorized bytes by opaque key. Never resolve a client path or URL.
export function playback(
  db: DatabaseSync,
  session: BoardSession,
  id: string,
  version: number,
  library: ReadonlyMap<string, Blob>,
) {
  authorize(session, "media");
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("Invalid media request");
  const evidence = current(db, id, version).evidence;
  const blob =
    evidence &&
    !evidence.archived &&
    /^[a-zA-Z0-9_-]+$/.test(evidence.id) &&
    library.get(evidence.id);
  if (!blob || !["video/mp4", "video/webm", "image/png", "image/jpeg"].includes(blob.type))
    throw new Error("Media unavailable");
  return blob;
}
export function queueState(db: DatabaseSync, session: BoardSession) {
  return reviewIndex(db, session).filter((item) =>
    ["queued", "running", "failed", "finished"].includes(item.stage),
  );
}

const actions: Action[] = [
  "complete-request",
  "resolve",
  "return",
  "approve",
  "transfer",
  "retry",
  "start",
  "finish",
  "fail",
  "clear",
  "restore",
  "restart",
  "rescan",
  "dedupe",
  "auto",
  "submit",
  "ask",
];
const operations: BoardMutation[] = actions.map((operation) => ({
  feature: "review",
  operation,
  apply(db, input, actor) {
    if (
      !input ||
      typeof input !== "object" ||
      !("id" in input) ||
      typeof input.id !== "string" ||
      !("version" in input) ||
      typeof input.version !== "number" ||
      !Number.isSafeInteger(input.version) ||
      !("value" in input) ||
      typeof input.value !== "string" ||
      input.value.length > 2000
    )
      throw new Error("Invalid decision");
    installReview(db);
    const item = current(db, input.id, input.version);
    const value = input.value.trim();
    function requireState(ok: unknown) {
      if (!ok) throw new Error("Decision unavailable");
    }
    switch (operation) {
      case "complete-request": {
        requireState(
          db.prepare("DELETE FROM review_requests WHERE id=? AND operation=?").run(item.id, value)
            .changes === 1,
        );
        if (value === "restore" && item.evidence) item.evidence.archived = false;
        break;
      }
      case "resolve":
        requireState(
          ["blocked", "question"].includes(item.stage) &&
            value &&
            (!item.choices?.length || item.choices.includes(value)),
        );
        item.stage = "resolved";
        break;
      case "return":
      case "approve":
        requireState(
          item.stage === "review" && (operation === "return" ? value : !item.evidence?.archived),
        );
        item.stage = operation === "return" ? "returned" : "resolved";
        break;
      case "submit":
      case "ask":
        requireState(item.stage === "returned" && value);
        item.stage = operation === "ask" ? "question" : "review";
        item.detail = value;
        break;
      case "transfer":
        requireState(item.stage === "bug" && value !== item.owner && item.targets?.includes(value));
        item.owner = value;
        break;
      case "retry":
        requireState(item.stage === "failed");
        item.stage = "queued";
        item.attempts = (item.attempts ?? 0) + 1;
        break;
      case "start": {
        requireState(item.stage === "queued" && item.machine);
        const slots = db
          .prepare(
            "SELECT slot FROM review_slots WHERE machine=? AND job IS NULL ORDER BY slot LIMIT 2",
          )
          .all(item.machine!);
        requireState(slots.length === 2);
        item.slots = slots.map((row) => String(row.slot));
        for (const slot of item.slots)
          requireState(
            db
              .prepare("UPDATE review_slots SET job=? WHERE machine=? AND slot=? AND job IS NULL")
              .run(item.id, item.machine!, slot).changes === 1,
          );
        item.stage = "running";
        break;
      }
      case "finish":
      case "fail":
        requireState(item.stage === "running" && item.machine);
        requireState(
          db
            .prepare("UPDATE review_slots SET job=NULL WHERE machine=? AND job=?")
            .run(item.machine!, item.id).changes === 2,
        );
        item.slots = [];
        item.stage = operation === "finish" ? "finished" : "failed";
        break;
      case "clear":
        requireState(["failed", "finished"].includes(item.stage));
        item.stage = "cleared";
        break;
      case "restore":
      case "restart":
      case "rescan":
      case "dedupe":
      case "auto":
        if (operation === "restore") requireState(item.evidence?.archived);
        else if (operation === "restart") requireState(item.stage === "failed");
        else requireState(item.stage === "review");
        requireState(
          db.prepare("INSERT OR IGNORE INTO review_requests VALUES(?,?)").run(item.id, operation)
            .changes === 1,
        );
        break;
    }
    item.version++;
    const text = operation + (value ? " · " + value : "");
    item.history.push(actor + " · " + text);
    saveEntry(db, item);
    return { ticket: item.id, text };
  },
}));
export default operations;
