import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as NodeSqlite from "node:sqlite";
import type { BoardMutation, BoardSession } from "../writer.ts";
import {
  controls,
  initialDevices,
  makeShotMeta,
  normalizeDeviceState,
  transition,
  type BoardDeviceCommand,
  type Control,
  type DeckBackend,
  type DeckBackendResult,
  type DeviceState,
} from "../../../../../../packages/contracts/src/galaxy/board/devices/index.ts";

const BACKEND_OPS = new Set<Control>([
  "drive-queue",
  "find",
  "wake",
  "film",
  "qa",
  "shot",
  "pull",
  "minimize",
]);

export interface DeviceRequestRecord {
  readonly id: number;
  readonly actor: string;
  readonly operation: Control;
  readonly payload: string;
  readonly status: "pending" | "claimed" | "queued" | "done" | "offline" | "timeout" | "failed";
  readonly result: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

interface StoredRequestPayload {
  readonly revision?: number;
  readonly previousCapture?: number | null;
  readonly previousFilming?: boolean;
  readonly capture?: number | null;
  readonly filming?: boolean;
  readonly docked?: boolean;
  readonly minimized?: boolean;
  readonly queue?: number;
}

function hasTable(db: NodeSqlite.DatabaseSync, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function ensureTables(db: NodeSqlite.DatabaseSync): void {
  db.exec("CREATE TABLE IF NOT EXISTS board_devices(actor TEXT PRIMARY KEY, state TEXT NOT NULL)");
  db.exec(
    `CREATE TABLE IF NOT EXISTS board_device_requests(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor TEXT NOT NULL,
      operation TEXT NOT NULL,
      payload TEXT NOT NULL,
      status TEXT NOT NULL,
      result TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
  );
}

function sqliteNow(db: NodeSqlite.DatabaseSync): number {
  return Number(
    db.prepare("SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER) AS now").get()?.now ?? 0,
  );
}

export function readDevices(db: NodeSqlite.DatabaseSync, actor: string): DeviceState {
  if (!hasTable(db, "board_devices")) return initialDevices();
  const row = db.prepare("SELECT state FROM board_devices WHERE actor=?").get(actor);
  return row ? normalizeDeviceState(JSON.parse(String(row.state))) : initialDevices();
}

export function readDeviceRequests(
  db: NodeSqlite.DatabaseSync,
  actor: string,
): readonly DeviceRequestRecord[] {
  if (!hasTable(db, "board_device_requests")) return [];
  const rows = db
    .prepare(
      "SELECT id, actor, operation, payload, status, result, created_at, updated_at FROM board_device_requests WHERE actor=? ORDER BY id ASC",
    )
    .all(actor) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    id: Number(row.id),
    actor: String(row.actor),
    operation: String(row.operation) as Control,
    payload: String(row.payload),
    status: String(row.status) as DeviceRequestRecord["status"],
    result: row.result === null || row.result === undefined ? null : String(row.result),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }));
}

export function countPendingDeviceRequests(
  db: NodeSqlite.DatabaseSync,
  actor: string,
  operation?: Control,
): number {
  if (!hasTable(db, "board_device_requests")) return 0;
  const row = operation
    ? db
        .prepare(
          "SELECT COUNT(*) AS count FROM board_device_requests WHERE actor=? AND operation=? AND status IN ('pending','claimed','queued')",
        )
        .get(actor, operation)
    : db
        .prepare(
          "SELECT COUNT(*) AS count FROM board_device_requests WHERE actor=? AND status IN ('pending','claimed','queued')",
        )
        .get(actor);
  return Number(row?.count ?? 0);
}

async function runBackendOperation(
  backend: DeckBackend,
  operation: Control,
  payload: StoredRequestPayload,
  fallbackNow: number,
): Promise<DeckBackendResult | null> {
  switch (operation) {
    case "find":
      return backend.find();
    case "wake":
      return backend.wake();
    case "film":
      return backend.film(Boolean(payload.filming));
    case "qa":
      return backend.qa(Boolean(payload.docked));
    case "shot":
      return backend.shot(typeof payload.capture === "number" ? payload.capture : fallbackNow);
    case "pull":
      return backend.pull(typeof payload.capture === "number" ? payload.capture : null);
    case "minimize":
      return backend.minimize(Boolean(payload.minimized));
    case "drive-queue":
      return backend.driveQueue(typeof payload.queue === "number" ? payload.queue : 1);
    default:
      return null;
  }
}

type BackendOutcome =
  | { readonly kind: "ok"; readonly value: DeckBackendResult | null }
  | { readonly kind: "timeout" }
  | { readonly kind: "rejected"; readonly error: string };

async function executeBackendSafely(
  backend: DeckBackend,
  operation: Control,
  payload: StoredRequestPayload,
  fallbackNow: number,
  timeoutMs: number | undefined,
): Promise<BackendOutcome> {
  const safePromise: Promise<BackendOutcome> = Promise.resolve()
    .then(() => runBackendOperation(backend, operation, payload, fallbackNow))
    .then(
      (value): BackendOutcome => ({ kind: "ok", value }),
      (cause): BackendOutcome => ({
        kind: "rejected",
        error: cause instanceof Error ? cause.message : "Deck backend rejected request",
      }),
    );
  if (!timeoutMs || timeoutMs <= 0) return safePromise;
  const result = await Effect.runPromise(
    Effect.promise(() => safePromise).pipe(Effect.timeoutOption(timeoutMs)),
  );
  return Option.isSome(result) ? result.value : { kind: "timeout" };
}

function claimNextRequest(
  db: NodeSqlite.DatabaseSync,
  actor: string,
  statuses: readonly string[],
): { readonly id: number; readonly operation: Control; readonly payload: string } | null {
  db.exec("BEGIN IMMEDIATE");
  try {
    if (!hasTable(db, "board_device_requests")) {
      db.exec("COMMIT");
      return null;
    }
    const placeholders = statuses.map(() => "?").join(",");
    const candidate = db
      .prepare(
        `SELECT id, operation, payload FROM board_device_requests WHERE actor=? AND status IN (${placeholders}) ORDER BY id ASC LIMIT 1`,
      )
      .get(actor, ...statuses) as { id: number; operation: string; payload: string } | undefined;
    if (!candidate) {
      db.exec("COMMIT");
      return null;
    }
    const now = sqliteNow(db);
    const updated = db
      .prepare(
        `UPDATE board_device_requests SET status='claimed', updated_at=? WHERE id=? AND status IN (${placeholders})`,
      )
      .run(now, candidate.id, ...statuses);
    db.exec("COMMIT");
    if (updated.changes !== 1) return null;
    return {
      id: Number(candidate.id),
      operation: String(candidate.operation) as Control,
      payload: String(candidate.payload),
    };
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

function rollbackOptimisticState(
  next: DeviceState,
  operation: Control,
  payload: StoredRequestPayload,
): void {
  if (operation === "shot") {
    const restoredCapture =
      typeof payload.previousCapture === "number" ? payload.previousCapture : null;
    next.capture = restoredCapture;
    next.shot = makeShotMeta(restoredCapture);
  }
  if (operation === "film") {
    next.filming = Boolean(payload.previousFilming);
    next.activeJob = next.filming || next.dictating;
  }
}

export async function processPendingDeviceRequests(
  db: NodeSqlite.DatabaseSync,
  _write: (session: BoardSession, command: BoardDeviceCommand) => number,
  session: BoardSession,
  backend: DeckBackend,
  options?: { readonly timeoutMs?: number; readonly drainQueued?: boolean },
): Promise<number> {
  if (!session.authority || !session.paired || !session.actor.trim()) return 0;
  if (!hasTable(db, "board_device_requests")) return 0;

  let processed = 0;
  for (;;) {
    const statuses =
      options?.drainQueued && backend.isOnline() ? ["pending", "queued"] : ["pending"];
    // Atomically claim one request under a brief SQLite write lock so overlapping drains never duplicate I/O.
    const row = claimNextRequest(db, session.actor, statuses);
    if (!row) break;

    const payload = JSON.parse(row.payload) as StoredRequestPayload;
    // Run the DeckBackend call outside any SQLite transaction so slow hardware never blocks writes.
    const outcome = await executeBackendSafely(
      backend,
      row.operation,
      payload,
      sqliteNow(db),
      options?.timeoutMs,
    );
    const now = sqliteNow(db);
    db.exec("BEGIN IMMEDIATE");
    try {
      ensureTables(db);
      const current = readDevices(db, session.actor);
      const next: DeviceState = {
        ...current,
        queuedJobs: [...current.queuedJobs],
        shot: { ...current.shot },
      };
      if (outcome.kind === "timeout") {
        rollbackOptimisticState(next, row.operation, payload);
        next.online = false;
        next.revision += 1;
        next.message = "Deck request timed out";
        db.prepare(
          "UPDATE board_device_requests SET status=?, result=?, updated_at=? WHERE id=?",
        ).run("timeout", JSON.stringify({ ok: false, error: "timeout" }), now, row.id);
      } else if (outcome.kind === "rejected") {
        rollbackOptimisticState(next, row.operation, payload);
        next.online = false;
        next.revision += 1;
        next.message = "Deck request failed: " + outcome.error;
        db.prepare(
          "UPDATE board_device_requests SET status=?, result=?, updated_at=? WHERE id=?",
        ).run("failed", JSON.stringify({ ok: false, error: outcome.error }), now, row.id);
      } else if (outcome.value) {
        const result = outcome.value;
        next.online = result.online && !next.suspended;
        if (result.queued) {
          if (row.operation === "film") {
            next.filming = false;
            next.activeJob = next.dictating;
          }
          if (!next.queuedJobs.includes(row.operation)) {
            next.queuedJobs = [...next.queuedJobs, row.operation];
          }
          next.revision += 1;
          next.message = result.message;
          db.prepare(
            "UPDATE board_device_requests SET status=?, result=?, updated_at=? WHERE id=?",
          ).run(
            "queued",
            JSON.stringify({ ok: true, queued: true, message: result.message }),
            now,
            row.id,
          );
        } else if (!result.ok) {
          rollbackOptimisticState(next, row.operation, payload);
          next.revision += 1;
          next.message = result.message;
          db.prepare(
            "UPDATE board_device_requests SET status=?, result=?, updated_at=? WHERE id=?",
          ).run(
            result.online ? "done" : "offline",
            JSON.stringify({ ok: false, online: result.online, message: result.message }),
            now,
            row.id,
          );
        } else {
          if (row.operation === "shot" && typeof result.captureAt === "number") {
            next.capture = result.captureAt;
            next.shot = makeShotMeta(result.captureAt);
          }
          if (row.operation === "film") {
            next.filming = Boolean(payload.filming);
            next.activeJob = next.filming || next.dictating;
          }
          if (next.queuedJobs.includes(row.operation)) {
            next.queuedJobs = next.queuedJobs.filter((job) => job !== row.operation);
          }
          next.message = result.message;
          db.prepare(
            "UPDATE board_device_requests SET status=?, result=?, updated_at=? WHERE id=?",
          ).run(
            "done",
            JSON.stringify({ ok: true, online: result.online, message: result.message }),
            now,
            row.id,
          );
        }
      }
      db.prepare("INSERT OR REPLACE INTO board_devices VALUES (?,?)").run(
        session.actor,
        JSON.stringify(next),
      );
      db.exec("COMMIT");
      processed += 1;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }
  return processed;
}

export default controls.map(
  (operation) =>
    ({
      feature: "devices",
      operation,
      apply(db, input, actor) {
        if (
          !input ||
          typeof input !== "object" ||
          !("revision" in input) ||
          typeof input.revision !== "number"
        )
          throw new Error("Missing device revision");
        const now = sqliteNow(db);
        const prior = readDevices(db, actor);
        const next = transition(prior, operation, input.revision, now);
        ensureTables(db);
        db.prepare("INSERT OR REPLACE INTO board_devices VALUES (?,?)").run(
          actor,
          JSON.stringify(next),
        );
        if (BACKEND_OPS.has(operation)) {
          db.prepare(
            "INSERT INTO board_device_requests(actor, operation, payload, status, result, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
          ).run(
            actor,
            operation,
            JSON.stringify({
              revision: next.revision,
              previousCapture: prior.capture,
              previousFilming: prior.filming,
              capture: next.capture,
              filming: next.filming,
              docked: next.docked,
              minimized: next.minimized,
              queue: next.queue,
            }),
            "pending",
            null,
            now,
            now,
          );
        }
        return { ticket: "devices", text: next.message };
      },
    }) satisfies BoardMutation,
);
