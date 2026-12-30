import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { BoardCommand } from "@t3tools/contracts/galaxy/board";

// Construct only from the authenticated host session. Never decode these fields from a command.
export interface BoardSession {
  readonly authority: boolean;
  readonly paired: boolean;
  readonly actor: string;
  readonly grants: ReadonlySet<string>;
}
export interface BoardMutation {
  readonly feature: string;
  readonly operation: string;
  // Synchronous, database-only. Read current state under the write lock.
  readonly apply: (
    db: DatabaseSync,
    input: unknown,
    actor: string,
  ) => { ticket: string; text: string };
}

export function createWriter(db: DatabaseSync, mutations: readonly BoardMutation[]) {
  const handlers = new Map<string, BoardMutation>();
  for (const mutation of mutations) {
    const key = mutation.feature + "/" + mutation.operation;
    if (!/^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/.test(key) || handlers.has(key))
      throw new Error("Invalid or duplicate board operation");
    handlers.set(key, mutation);
  }
  db.exec("PRAGMA busy_timeout=10000");
  return (session: BoardSession, command: BoardCommand): number => {
    const key = command.feature + "/" + command.operation;
    const handler = handlers.get(key);
    if (
      session.authority !== true ||
      session.paired !== true ||
      !session.actor ||
      !handler ||
      !session.grants.has(key)
    )
      throw new Error("Access denied");
    if (typeof command.requestId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(command.requestId))
      throw new Error("Invalid request ID");
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([key, command.input]))
      .digest("hex");
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS board_receipts (
        actor TEXT NOT NULL, request TEXT NOT NULL, fingerprint TEXT NOT NULL,
        event INTEGER NOT NULL, PRIMARY KEY(actor,request))`);
      const prior = db
        .prepare("SELECT fingerprint,event FROM board_receipts WHERE actor=? AND request=?")
        .get(session.actor, command.requestId);
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new Error("Request ID conflict");
        db.exec("COMMIT");
        return Number(prior.event);
      }
      const { ticket, text } = handler.apply(db, command.input, session.actor);
      const event = db
        .prepare("INSERT INTO events(ticket,at,who,action,text) VALUES(?,?,?,?,?)")
        .run(ticket, new Date().toISOString(), session.actor, key, text).lastInsertRowid;
      db.prepare("INSERT INTO board_receipts VALUES(?,?,?,?)").run(
        session.actor,
        command.requestId,
        fingerprint,
        event,
      );
      db.exec("COMMIT");
      return Number(event);
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  };
}
