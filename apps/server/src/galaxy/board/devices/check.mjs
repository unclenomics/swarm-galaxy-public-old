import * as NodeAssert from "node:assert/strict";
import * as NodeSqlite from "node:sqlite";
import { createWriter } from "../writer.ts";
import operations, { readDevices } from "./operations.ts";
import { deckRequest } from "./routes.ts";
const db = new NodeSqlite.DatabaseSync(":memory:");
db.exec(
  "CREATE TABLE events(id INTEGER PRIMARY KEY,ticket TEXT,at TEXT,who TEXT,action TEXT,text TEXT)",
);
const session = {
  actor: "fixture",
  authority: true,
  paired: true,
  grants: new Set(["devices/read", ...operations.map((op) => "devices/" + op.operation)]),
};
const write = createWriter(db, operations);
const read = (path) => deckRequest(db, session, write, "GET", "/api/deck/" + path);
const send = (action, revision = read("status").revision) =>
  deckRequest(db, session, write, "POST", "/api/deck/control", {
    action,
    revision,
    requestId: "op-" + revision + "-" + action,
  });
NodeAssert.throws(
  () => deckRequest(db, { ...session, paired: false }, write, "GET", "/api/deck/status"),
  /denied/,
);
NodeAssert.throws(() => send("unknown"), /Unknown/);
NodeAssert.throws(() => read("pull"), /unavailable/);
NodeAssert.deepEqual(send("drive-queue", 0), send("drive-queue", 0));
NodeAssert.equal(read("drive").queued, 1);
NodeAssert.throws(() => send("film", 0), /changed/);
for (const action of ["film", "dictation", "phone", "dock", "mascot", "qa", "shot", "pull"])
  send(action);
const snapshot = read("pull");
NodeAssert.deepEqual(read("shot?at=" + snapshot.at), snapshot);
NodeAssert.throws(() => read("shot?at=1"), /unavailable/);
send("suspend");
NodeAssert.throws(() => send("film"), /Wake/);
send("find");
send("wake");
const state = read("status?pane=1");
NodeAssert.equal(state.filming, false);
NodeAssert.equal(state.dictating, false);
NodeAssert.equal(state.suspended, false);
NodeAssert.equal(state.phone, true);
NodeAssert.equal(state.docked, true);
NodeAssert.equal(readDevices(db, "other").revision, 0);
db.close();
console.log("Deck routes, grants, replay, revision, isolation and lifecycle passed");
