import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createWriter } from "../writer.ts";
import operations, {
  installReview,
  saveEntry,
  queueState,
  playback,
  reviewIndex,
} from "./operations.ts";
export function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE events(ticket,at,who,action,text)");
  installReview(db);
  const actor = {
    authority: true,
    paired: true,
    actor: "Reviewer",
    grants: new Set([
      "review/index",
      "review/media",
      ...operations.map((op) => "review/" + op.operation),
    ]),
  };
  const write = createWriter(db, operations);
  for (const entry of [
    {
      id: "QA-1",
      title: "Harbor crossing",
      stage: "review",
      detail: "Check that the landing stays visible throughout the crossing.",
      evidence: { id: "demo", label: "Scripted playback sample", archived: false },
    },
    { id: "QA-2", title: "Choose a route", stage: "blocked", choices: ["North", "South"] },
    {
      id: "QA-3",
      title: "Missing marker",
      stage: "bug",
      owner: "Map",
      targets: ["Map", "Navigation"],
    },
    { id: "QA-4", title: "Harbor recording", stage: "failed", machine: "Studio" },
    {
      id: "QA-5",
      title: "Earlier take",
      stage: "review",
      evidence: { id: "archive", label: "Previous run", archived: true },
    },
  ])
    saveEntry(db, { version: 1, history: [], detail: "", ...entry });
  return { db, actor, write, entries: () => reviewIndex(db, actor) };
}
const { db, actor, write, entries } = fixture();
const command = (operation, id, value = "", version = 1, requestId = operation) => ({
  feature: "review",
  operation,
  input: { id, version, value },
  requestId,
});
const media = new Map([["demo", new Blob(["test"], { type: "video/mp4" })]]);
assert.equal(playback(db, actor, "QA-1", 1, media), media.get("demo"));
for (const id of ["../demo", "C:\\demo", "%2e%2e", "QA-5", "https://invalid"])
  assert.throws(() => playback(db, actor, id, 1, media));
assert.throws(() => playback(db, { ...actor, paired: false }, "QA-1", 1, media), /denied/);
assert.throws(() => write({ ...actor, grants: new Set() }, command("approve", "QA-1")), /denied/);
assert.throws(() => write(actor, command("return", "QA-1")), /unavailable/);
write(actor, command("return", "QA-1", "Show the landing"));
assert.throws(() => write(actor, command("approve", "QA-1")), /Stale/);
write(actor, command("resolve", "QA-2", "North"));
assert.throws(() => write(actor, command("transfer", "QA-3", "Unknown")), /unavailable/);
write(actor, command("transfer", "QA-3", "Navigation"));
assert.equal(entries()[2].owner, "Navigation");
assert.deepEqual(
  entries()
    .slice(0, 2)
    .map((e) => e.stage),
  ["returned", "resolved"],
);
const retry = command("retry", "QA-4");
assert.equal(write(actor, retry), write(actor, retry));
assert.throws(() => write(actor, { ...retry, requestId: "again" }), /Stale/);
assert.equal(queueState(db, actor)[0].attempts, 1);
db.exec(
  "INSERT INTO review_slots VALUES('Studio','A',NULL),('Remote','B',NULL),('Studio','C','busy')",
);
const start = command("start", "QA-4", "", 2);
assert.throws(() => write(actor, start), /unavailable/);
db.exec("INSERT INTO review_slots VALUES('Studio','D',NULL)");
write(actor, start);
assert.deepEqual(queueState(db, actor)[0].slots, ["A", "D"]);
write(actor, command("finish", "QA-4", "", 3));
assert.equal(db.prepare("SELECT count(*) n FROM review_slots WHERE job IS NOT NULL").get().n, 1);
write(actor, command("restore", "QA-5"));
assert.throws(() => write(actor, command("restore", "QA-5", "", 2, "duplicate")), /unavailable/);
write(actor, command("complete-request", "QA-5", "restore", 2));
assert.equal(entries()[4].evidence.archived, false);
assert.throws(
  () => write(actor, command("complete-request", "QA-5", "restore", 3, "twice")),
  /unavailable/,
);
db.close();
console.log(
  "Passed: media access and unsafe paths, permissions, return, stale decision, resolve, transfer, one retry, paired slots, release and restore deduplication",
);
