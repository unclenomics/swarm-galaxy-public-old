import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { registerFeatures } from "../../packages/contracts/src/galaxy/board/index.ts";
import { createWriter } from "../../apps/server/src/galaxy/board/writer.ts";

const feature = { id: "sample", title: "Sample", order: 1 };
assert.throws(() => registerFeatures([feature, feature]), /Duplicate/);
assert.throws(() => registerFeatures([{ ...feature, id: "../sample" }]), /Invalid/);
const folder = mkdtempSync(join(tmpdir(), "board-check-"));
const path = join(folder, "sample.sqlite");
const db = new DatabaseSync(path);
try {
  db.exec(`CREATE TABLE tickets(id TEXT PRIMARY KEY, value INTEGER);
    INSERT INTO tickets VALUES ('QA-1',0);
    CREATE TABLE events(id INTEGER PRIMARY KEY, ticket TEXT, at TEXT, who TEXT, action TEXT, text TEXT);`);
  const mutation = {
    feature: "sample",
    operation: "increment",
    apply(connection, input) {
      connection.exec("UPDATE tickets SET value=value+1 WHERE id='QA-1'");
      if (input !== 1) throw new Error("Rollback");
      return { ticket: "QA-1", text: "Incremented" };
    },
  };
  const write = createWriter(db, [mutation]);
  const actor = {
    actor: "app",
    authority: true,
    paired: true,
    grants: new Set(["sample/increment"]),
  };
  const cmd = { feature: "sample", operation: "increment", requestId: "first", input: 1 };
  for (const invalid of [{ paired: false }, { authority: false }, { grants: new Set() }]) {
    assert.throws(() => write({ ...actor, ...invalid }, cmd), /Access denied/);
  }
  assert.throws(() => write(actor, { ...cmd, input: 0 }), /Rollback/);
  assert.equal(db.prepare("SELECT value FROM tickets").get().value, 0);
  assert.equal(write(actor, cmd), 1);
  assert.equal(write(actor, cmd), 1);
  assert.throws(() => write(actor, { ...cmd, input: 2 }), /conflict/);
  // The CLI holds the first transaction before the app attempts to acquire the same lock.
  const cli = spawn(
    process.platform === "win32" ? "python" : "python3",
    [
      "-B",
      "-c",
      `
import sqlite3,sys,time
db=sqlite3.connect(sys.argv[1],timeout=10)
for n in range(30):
    with db:
        db.execute("BEGIN IMMEDIATE")
        if n==0:
            print("locked",flush=True)
            time.sleep(.1)
        db.execute("UPDATE tickets SET value=value+1 WHERE id='QA-1'")
        db.execute("INSERT INTO events(ticket,who,action) VALUES('QA-1','cli','increment')")
db.close()
`,
      path,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const done = once(cli, "exit");
  await Promise.race([
    once(cli.stdout, "data"),
    done.then(() => {
      throw Error("CLI did not acquire lock");
    }),
  ]);
  for (let i = 0; i < 30; i++) write(actor, { ...cmd, requestId: "edit-" + i });
  assert.equal((await done)[0], 0);
  assert.equal(db.prepare("SELECT value FROM tickets").get().value, 61);
  const events = db.prepare("SELECT id,who FROM events ORDER BY id").all();
  assert.deepEqual(
    events.map((row) => row.id),
    Array.from({ length: 61 }, (_, i) => i + 1),
  );
  assert.equal(events.filter((row) => row.who === "cli").length, 30);
  console.log(
    "Registry, authority, permissions, rollback, retry, conflict and 61 ordered edits passed",
  );
} finally {
  db.close();
  rmSync(folder, { recursive: true, force: true });
}
