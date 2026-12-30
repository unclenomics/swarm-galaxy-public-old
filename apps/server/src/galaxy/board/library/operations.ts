import type * as NodeSqlite from "node:sqlite";
import { createWriter, type BoardMutation, type BoardSession } from "../writer.ts";
import work from "../work/operations.ts";
import {
  actions,
  stages,
  statuses,
  type Clip,
  type Story,
  type Collection,
  type LibraryPort,
} from "../../../../../../packages/contracts/src/galaxy/board/library/index.ts";

// Authority only. can must check the actor's effective grants for this project.
export interface LibraryServices {
  can(actor: string, grant: string, game: string): boolean;
  list(actor: string): Clip[];
  play(actor: string, handle: string): Promise<Blob>;
  restore(actor: string, handle: string): Promise<void>;
  status(
    db: NodeSqlite.DatabaseSync,
    actor: string,
    handle: string,
    status: Clip["status"],
    note: string,
  ): void;
}
const bindings = new WeakMap<NodeSqlite.DatabaseSync, LibraryServices>();
export function bindLibrary(db: NodeSqlite.DatabaseSync, services: LibraryServices) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS library_stories(id TEXT PRIMARY KEY, story TEXT NOT NULL); CREATE TABLE IF NOT EXISTS library_version(id INTEGER PRIMARY KEY, rev INTEGER NOT NULL); INSERT OR IGNORE INTO library_version VALUES(1,0)",
  );
  bindings.set(db, services);
}
function service(db: NodeSqlite.DatabaseSync) {
  const s = bindings.get(db);
  if (!s) throw Error("Library disconnected");
  return s;
}
function check(value: unknown, message = "Access denied"): asserts value {
  if (!value) throw Error(message);
}
function field(value: unknown, max = 100) {
  check(typeof value === "string" && value.trim() && value.length <= max, "Check required fields");
  return value.trim();
}
function key(value: unknown) {
  const id = field(value);
  check(/^[a-zA-Z0-9_-]+$/.test(id), "Invalid handle");
  return id;
}
function revision(db: NodeSqlite.DatabaseSync) {
  return Number(db.prepare("SELECT rev FROM library_version WHERE id=1").get()!.rev);
}
function authorize(session: BoardSession, action: string) {
  check(
    session.authority === true &&
      session.paired === true &&
      session.actor &&
      session.grants.has("library/" + action),
  );
}
export function readLibrary(db: NodeSqlite.DatabaseSync, session: BoardSession): Collection {
  authorize(session, "read");
  const s = service(db);
  const visible = (game: string) => s.can(session.actor, "library/read", game);
  const clips = s
    .list(session.actor)
    .filter((c) => visible(c.game))
    .map(({ id, title, game, status, note, availability }) => ({
      id: key(id),
      title,
      game,
      status,
      note,
      availability,
    }));
  const stories = db
    .prepare("SELECT story FROM library_stories ORDER BY rowid DESC")
    .all()
    .map((row) => JSON.parse(String(row.story)) as Story)
    .filter((row) => visible(row.game));
  return { revision: revision(db), stories, clips };
}
export function accessMedia(
  db: NodeSqlite.DatabaseSync,
  session: BoardSession,
  action: "restore",
  handle: string,
): Promise<void>;
export function accessMedia(
  db: NodeSqlite.DatabaseSync,
  session: BoardSession,
  action: "play",
  handle: string,
): Promise<Blob>;
export function accessMedia(
  db: NodeSqlite.DatabaseSync,
  session: BoardSession,
  action: "restore" | "play",
  handle: string,
) {
  check(action === "restore" || action === "play");
  authorize(session, action);
  const s = service(db);
  const clip = readLibrary(db, session).clips.find((c) => c.id === key(handle));
  check(clip && s.can(session.actor, "library/" + action, clip.game));
  check(clip.availability === (action === "restore" ? "Archived" : "Ready"), "Media unavailable");
  return s[action](session.actor, clip.id);
}
const operations: BoardMutation[] = actions.map((operation) => ({
  feature: "library",
  operation,
  apply(db, raw, actor) {
    const s = service(db);
    const input = raw as {
      revision: number;
      id: string;
      story: Story;
      status: Clip["status"];
      note: string;
    };
    check(input?.revision === revision(db), "Library changed. Refresh and try again.");
    const id = key(operation === "save" ? input.story?.id : input.id);
    const row = db.prepare("SELECT story FROM library_stories WHERE id=?").get(id);
    const old = row ? (JSON.parse(String(row.story)) as Story) : undefined;
    const clip = (ref: string) => s.list(actor).find((c) => c.id === key(ref));
    const game =
      operation === "status" ? clip(id)?.game : (old?.game ?? field(input.story?.game, 24));
    check(game && s.can(actor, "library/read", game) && s.can(actor, "library/" + operation, game));
    let ticket = "";
    function save(story: Story) {
      db.prepare("INSERT OR REPLACE INTO library_stories VALUES(?,?)").run(
        id,
        JSON.stringify(story),
      );
    }
    if (operation === "status") {
      check(statuses.includes(input.status), "Invalid status");
      s.status(
        db,
        actor,
        id,
        input.status,
        input.status === "Changes" ? field(input.note, 400) : "",
      );
    } else if (operation === "save") {
      const story = input.story;
      check(
        !old?.ticket &&
          story.game === game &&
          /^[a-z][a-z0-9-]*$/.test(game) &&
          stages.includes(story.stage),
      );
      check(
        Array.isArray(story.clips) &&
          story.clips.length <= 40 &&
          story.clips.every((ref) => clip(ref)?.game === game),
        "Unknown attachment",
      );
      save({
        id,
        game,
        title: field(story.title, 240),
        brief: field(story.brief, 10000),
        outcome: field(story.outcome, 2000),
        stage: story.stage,
        clips: [...new Set(story.clips)],
      });
    } else {
      check(old && !old.ticket, "Idea unavailable or already converted");
      if (operation === "remove") db.prepare("DELETE FROM library_stories WHERE id=?").run(id);
      else {
        check(s.can(actor, "work/create", game));
        ticket = work
          .find((op) => op.operation === "create")!
          .apply(
            db,
            {
              // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- The synchronous board writer cannot run effects inside a SQLite transaction.
              id: "IDEA-" + crypto.randomUUID().slice(0, 8).toUpperCase(),
              game,
              title: old.title,
              body: [old.brief, ...old.clips.map((ref) => "Media: " + ref)].join("\n"),
              done_when: old.outcome,
              priority: 3,
            },
            actor,
          ).ticket;
        check(ticket);
        save({ ...old, ticket });
      }
    }
    db.exec("UPDATE library_version SET rev=rev+1 WHERE id=1");
    return { ticket, text: "Library " + operation + " " + id };
  },
}));
export default operations;

// Resolve the session per call so a revoked pairing cannot reuse an old connection.
export function connectLibrary(
  db: NodeSqlite.DatabaseSync,
  current: () => BoardSession,
): LibraryPort {
  const write = createWriter(db, operations);
  return {
    read: async () => readLibrary(db, current()),
    send: async ({ operation, ...input }, revision, requestId) => {
      const session = current();
      authorize(session, "read");
      if (operation === "convert") check(session.grants.has("work/create"));
      write(session, { feature: "library", operation, input: { ...input, revision }, requestId });
    },
    restore: async (handle) => accessMedia(db, current(), "restore", handle),
    play: async (handle) => accessMedia(db, current(), "play", handle),
  };
}
