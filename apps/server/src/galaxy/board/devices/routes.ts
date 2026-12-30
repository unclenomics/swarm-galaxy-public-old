import {
  parseControl,
  type BoardDeviceCommand,
} from "../../../../../../packages/contracts/src/galaxy/board/devices/index.ts";
import { readDevices } from "./operations.ts";
import type { BoardSession } from "../writer.ts";
import type * as NodeSqlite from "node:sqlite";

export function deckRequest(
  db: NodeSqlite.DatabaseSync,
  session: BoardSession,
  write: (session: BoardSession, command: BoardDeviceCommand) => number,
  method: string,
  path: string,
  body?: unknown,
) {
  if (!session.authority || !session.paired || !session.actor) throw new Error("Access denied");
  const url = new URL(path, "https://fixture.invalid");
  if (method === "POST" && path === "/api/deck/control") {
    if (
      !body ||
      typeof body !== "object" ||
      !("action" in body) ||
      !("requestId" in body) ||
      typeof body.requestId !== "string" ||
      !("revision" in body) ||
      typeof body.revision !== "number"
    )
      throw new Error("Invalid control");
    const operation = parseControl(body.action);
    return {
      event: write(session, {
        feature: "devices",
        operation,
        requestId: body.requestId,
        input: { revision: body.revision },
      }),
    };
  }
  if (method !== "GET" || !session.grants.has("devices/read")) throw new Error("Access denied");
  const state = readDevices(db, session.actor);
  switch (url.pathname) {
    case "/api/deck/drive":
      return { queued: state.queue };
    case "/api/deck/status":
      return url.searchParams.get("pane") === "1"
        ? state
        : { suspended: state.suspended, revision: state.revision };
    case "/api/deck/shot":
      if (url.searchParams.get("at") !== String(state.capture))
        throw new Error("Snapshot unavailable");
      return snapshot(state.capture);
    case "/api/deck/pull":
      return snapshot(state.capture);
    default:
      throw new Error("Unknown Deck route");
  }
}
function snapshot(at: number | null) {
  if (at === null) throw new Error("Snapshot unavailable");
  return { at, fixture: true, width: 1280, height: 800 };
}
