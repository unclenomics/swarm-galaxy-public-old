import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createWriter } from "../writer.ts";
import operations, { bindWorkServices, readWork } from "./operations.ts";

export function sample(db) {
  db.exec(`
 CREATE TABLE groups(id TEXT PRIMARY KEY,game TEXT,name TEXT,priority INTEGER,priority_by TEXT,depends TEXT);
 CREATE TABLE tickets(id TEXT PRIMARY KEY,title TEXT,game TEXT,created TEXT,updated TEXT,grp TEXT DEFAULT '',depends TEXT DEFAULT '[]',body TEXT,done_when TEXT,priority INTEGER DEFAULT 0,priority_by TEXT,owner TEXT DEFAULT '',state TEXT DEFAULT 'open',archived INTEGER DEFAULT 0);
 CREATE TABLE sprints(id INTEGER PRIMARY KEY,name TEXT,state TEXT DEFAULT 'planned',created TEXT);
 CREATE TABLE sprint_items(item TEXT PRIMARY KEY,sprint INTEGER,pos REAL);
 CREATE TABLE claims(ticket TEXT PRIMARY KEY,thread TEXT,owner TEXT,at REAL);
 CREATE TABLE events(id INTEGER PRIMARY KEY,ticket TEXT,at TEXT,who TEXT,action TEXT,text TEXT);
 `);
}
export function sandbox(db) {
  db.exec("CREATE TABLE requests(ticket TEXT PRIMARY KEY, actor TEXT)");
  const session = {
    authority: true,
    paired: true,
    actor: "tester",
    grants: new Set(operations.map((o) => "work/" + o.operation)),
  };
  const write = createWriter(db, operations);
  return {
    read: () => readWork(db, session.actor),
    send: (operation, input, requestId = crypto.randomUUID(), actor = session.actor) =>
      write({ ...session, actor }, { feature: "work", operation, input, requestId }),
    bind: () =>
      bindWorkServices(db, {
        inactive: (_, id) => (id === "QA-11" ? "inactive-1" : ""),
        instruction: (tx, actor) =>
          tx.prepare("INSERT INTO requests VALUES(?,?)").run("temporary", actor),
        canSetPriority: (_, id, actor) => actor === "tester",
        dependencyReady: (_, id, state) => state === "done" || id === "QA-7",
        hold: (_, id) => (id === "QA-9" ? "Approval pending" : ""),
        enqueue: (tx, id, actor) => {
          tx.prepare("INSERT INTO requests VALUES(?,?)").run(id, actor);
          if (id === "QA-8") throw Error("Unavailable");
          tx.prepare("INSERT INTO claims(ticket,thread,owner,at) VALUES(?,?,?,?)").run(
            id,
            "sample-thread",
            actor,
            Date.now() / 1000,
          );
        },
      }),
  };
}
if (import.meta.main) {
  const folder = mkdtempSync(join(tmpdir(), "work-test-"));
  const path = join(folder, "sample.db");
  const db = new DatabaseSync(path);
  try {
    sample(db);
    const { read, send, bind } = sandbox(db);
    const create = (id, depends = [], grp = "") =>
      send("create", {
        id,
        game: "demo",
        title: "Organize samples",
        priority: 2,
        body: "",
        done_when: "",
        depends,
        grp,
      });
    const ticket = (id = "QA-1") => read().tickets.find((t) => t.id === id);
    create("QA-1");
    assert.throws(() => send("launch", ticket()), /unavailable/);
    bind();
    send("group", { id: "LAB", game: "demo", name: "Lab", depends: ["QA-1"] });
    create("QA-2", ["QA-1"]);
    create("QA-3", [], "LAB");
    create("QA-4", ["MISSING"]);
    create("QA-9");
    for (const id of ["QA-2", "QA-3", "QA-4", "QA-9"]) {
      assert.throws(() => send("claim", ticket(id)), /Blocked/);
      assert.throws(() => send("launch", ticket(id)), /Blocked/);
    }
    create("QA-7");
    create("QA-6");
    create("QA-5", ["QA-7"]);
    create("QA-10", ["QA-6"]);
    db.exec("UPDATE tickets SET state='review' WHERE id IN ('QA-7','QA-6')");
    assert.deepEqual(ticket("QA-5").blockers, []);
    assert.throws(() => send("launch", ticket("QA-10")), /Blocked/);
    const old = ticket();
    assert.throws(() => send("edit", { ...old, priority: 1 }, "protected", "peer"), /protected/);
    send("edit", { ...old, title: "Check samples" });
    assert.throws(() => send("edit", { ...old, title: "Lost edit" }), /Conflict/);
    const concurrent = ticket();
    const cli = (code) =>
      execFileSync(
        process.platform === "win32" ? "python" : "python3",
        ["-B", "-c", "import sqlite3,sys; db=sqlite3.connect(sys.argv[1]);" + code, path],
        { encoding: "utf8" },
      ).trim();
    cli("db.execute(\"UPDATE tickets SET title='CLI edit' WHERE id='QA-1'\");db.commit()");
    assert.throws(() => send("edit", concurrent), /Conflict/);
    assert.equal(ticket().title, "CLI edit");
    send("sprint", { action: "new", name: "First" });
    send("sprint", { sprint: 1, action: "active", expected: "active" });
    send("move", { ...ticket(), sprint: 1 });
    assert.equal(ticket().sprint, 1);
    send("delete", ticket());
    assert.throws(() => send("launch", ticket()), /unavailable/);
    send("restore", ticket());
    assert.equal(ticket().sprint, 0);
    send("attach", { ...ticket(), ref: "https://example.org/brief" });
    assert.throws(() => send("attach", { ...ticket(), ref: "javascript:void(0)" }), /HTTPS/);
    send("claim", ticket());
    assert.throws(() => send("launch", ticket(), "other", "peer"), /Owned/);
    send("release", ticket());
    create("QA-8");
    assert.throws(() => send("launch", ticket("QA-8")), /Unavailable/);
    assert.equal(ticket("QA-8").state, "open");
    send("claim", ticket());
    const launch = ticket();
    assert.equal(send("launch", launch, "retry"), send("launch", launch, "retry"));
    assert.throws(() => send("launch", ticket()), /assigned/);
    assert.equal(ticket().chat, "sample-thread");
    assert.equal(
      cli(
        "print(db.execute(\"SELECT title,state,owner FROM tickets WHERE id='QA-1'\").fetchone())",
      ),
      "('CLI edit', 'claimed', 'tester')",
    );
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM requests").get().n, 1);
    create("QA-11");
    send("claim", ticket("QA-11"));
    assert.throws(() => send("cleanup", { selected: [ticket("QA-11"), ticket()] }), /changed/);
    assert.equal(ticket("QA-11").state, "claimed");
    send("cleanup", { selected: [ticket("QA-11")] });
    assert.equal(ticket("QA-11").state, "open");
    send("spawn", { text: "Review the samples" }, "example");
    send("spawn", { text: "Review the samples" }, "example");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM requests").get().n, 2);
    console.log(
      "PASS · edit conflict, CLI visibility, group and ticket blockers, approval hold, sprint, restore, claim, ownership, rollback, one synthetic worker and chat",
    );
  } finally {
    db.close();
    rmSync(folder, { recursive: true, force: true });
  }
}
