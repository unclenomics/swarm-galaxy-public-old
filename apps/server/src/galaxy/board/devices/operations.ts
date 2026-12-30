import type * as NodeSqlite from "node:sqlite";
import type { BoardMutation } from "../writer.ts";
import {
  controls,
  initialDevices,
  transition,
  type DeviceState,
} from "../../../../../../packages/contracts/src/galaxy/board/devices/index.ts";

export function readDevices(db: NodeSqlite.DatabaseSync, actor: string): DeviceState {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='board_devices'").get())
    return initialDevices();
  const row = db.prepare("SELECT state FROM board_devices WHERE actor=?").get(actor);
  return row ? JSON.parse(String(row.state)) : initialDevices();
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
        const next = transition(
          readDevices(db, actor),
          operation,
          input.revision,
          Number(
            db.prepare("SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER) AS now").get()?.now,
          ),
        );
        db.exec(
          "CREATE TABLE IF NOT EXISTS board_devices(actor TEXT PRIMARY KEY, state TEXT NOT NULL)",
        );
        db.prepare("INSERT OR REPLACE INTO board_devices VALUES (?,?)").run(
          actor,
          JSON.stringify(next),
        );
        return { ticket: "devices", text: next.message };
      },
    }) satisfies BoardMutation,
);
