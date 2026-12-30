import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { BoardMutation } from "../writer.ts";
import {
  actions,
  type WorkList,
  type Ticket,
} from "../../../../../../packages/contracts/src/galaxy/board/work/index.ts";

// Only the authoritative host may supply these. Enqueue must be database-only,
// with dispatch after commit and a final eligibility check by the worker service.
export interface WorkServices {
  // The host checks proof, outstanding decisions and approval gates under the same lock.
  canSetPriority(db: DatabaseSync, id: string, actor: string): boolean;
  dependencyReady(db: DatabaseSync, id: string, state: string): boolean;
  // Return a stable activity revision only for a verified inactive assignment.
  inactive(db: DatabaseSync, id: string, actor: string): string;
  instruction(db: DatabaseSync, actor: string, text: string): void;
  hold(db: DatabaseSync, id: string, actor: string): string;
  enqueue(db: DatabaseSync, id: string, actor: string): void;
}
const hosts = new WeakMap<DatabaseSync, WorkServices>();
export function bindWorkServices(db: DatabaseSync, services: WorkServices) {
  hosts.set(db, services);
}
function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason);
}
function field(v: unknown, max = 100, optional = false) {
  check(
    typeof v === "string" && v.length <= max && (optional || v.trim()),
    "Invalid or missing field",
  );
  return v.trim();
}
function key(v: unknown) {
  const id = field(v).toUpperCase();
  check(/^[A-Z0-9][A-Z0-9._-]*$/.test(id), "Invalid identifier");
  return id;
}
function dependencies(value: unknown): string[] {
  check(Array.isArray(value) && value.length <= 100, "Invalid dependencies");
  return [...new Set(value.map(key))];
}
function priority(v: unknown) {
  check(typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 4, "Invalid priority");
  return v;
}
function digest(data: unknown) {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}
function list<T>(db: DatabaseSync, sql: string) {
  return db.prepare(sql).all() as unknown as T[];
}
function readRows(db: DatabaseSync, actor: string): WorkList {
  const groups = list<WorkList["groups"][number] & { depends: string }>(
    db,
    "SELECT id,game,name,priority,depends FROM groups ORDER BY id",
  );
  const sprints = list<WorkList["sprints"][number]>(
    db,
    "SELECT id,name,state FROM sprints ORDER BY id",
  );
  const history = list<WorkList["history"][number]>(
    db,
    "SELECT ticket,at,who,action,text FROM events ORDER BY id DESC LIMIT 500",
  );
  const rows = list<
    Omit<Ticket, "inactive" | "version" | "blockers" | "depends" | "attachments"> & {
      depends: string;
      archived: number;
    }
  >(
    db,
    "SELECT t.id,t.title,t.game,t.body,t.done_when,t.grp,t.depends,t.priority,t.state,t.owner,t.updated,t.archived,coalesce(s.sprint,0) sprint,coalesce(s.pos,0) pos,coalesce(c.thread,'') chat FROM tickets t LEFT JOIN sprint_items s ON s.item=t.id LEFT JOIN claims c ON c.ticket=t.id ORDER BY t.id",
  );
  const links = new Map<string, string[]>();
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='work_links'").get()) {
    for (const { ticket, ref } of list<{ ticket: string; ref: string }>(
      db,
      "SELECT ticket,ref FROM work_links ORDER BY ref",
    ))
      links.set(ticket, [...(links.get(ticket) ?? []), ref]);
  }
  const byId = new Map(rows.map((t) => [t.id.toUpperCase(), t]));
  const byGroup = new Map(groups.map((g) => [g.id.toUpperCase(), g]));
  const members = new Map<string, typeof rows>();
  for (const t of rows)
    if (t.grp && t.state !== "dropped") {
      const group = t.grp.toUpperCase();
      if (!members.has(group)) members.set(group, []);
      members.get(group)!.push(t);
    }
  const services = hosts.get(db);
  const ready = (row: (typeof rows)[number]) =>
    ["done", "review"].includes(row.state) &&
    services?.dependencyReady(db, row.id, row.state) === true;
  const tickets = rows
    .filter((t) => !t.archived || (t.archived === 2 && t.state === "dropped"))
    .map((t) => {
      const group = byGroup.get(t.grp.toUpperCase());
      const depends = dependencies(JSON.parse(t.depends));
      const blockers = [
        ...new Set([...depends, ...dependencies(JSON.parse(group?.depends ?? "[]"))]),
      ].filter((id) => {
        const item = byId.get(id);
        if (item) return !ready(item);
        const all = members.get(id);
        return !all?.length || !all.every(ready);
      });
      if (t.grp && !group) blockers.push("Missing group");
      if (t.state === "open" || t.state === "claimed") {
        const reason = services?.hold(db, t.id, actor) ?? "Worker service unavailable";
        if (reason) blockers.push(reason);
      }
      const attachments = links.get(t.id) ?? [];
      const inactive = t.state === "claimed" ? (services?.inactive(db, t.id, actor) ?? "") : "";
      return {
        ...t,
        depends,
        attachments,
        blockers,
        inactive,
        version: digest([t, attachments, inactive]),
      };
    });
  return {
    tickets,
    groups: groups.map(({ id, game, name, priority }) => ({ id, game, name, priority })),
    sprints,
    history,
  };
}
export function readWork(db: DatabaseSync, actor: string) {
  if (db.isTransaction) return readRows(db, actor);
  db.exec("BEGIN");
  try {
    const result = readRows(db, actor);
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}
const operations: BoardMutation[] = actions.map((operation) => ({
  feature: "work",
  operation,
  apply(db, raw, actor) {
    check(db.isTransaction, "Writer required");
    check(raw && typeof raw === "object" && !Array.isArray(raw), "Invalid request");
    const input = raw as Record<string, unknown>;
    const now = new Date().toISOString();
    if (operation === "spawn") {
      const services = hosts.get(db);
      check(services, "Worker service unavailable");
      services.instruction(db, actor, field(input.text, 8000));
      return { ticket: "work", text: "Temporary instruction queued" };
    }
    const data = readWork(db, actor);
    if (operation === "cleanup") {
      check(
        Array.isArray(input.selected) && input.selected.length > 0 && input.selected.length <= 200,
        "Select up to 200 inactive assignments",
      );
      const seen = new Set<string>();
      for (const candidate of input.selected) {
        const id = key(candidate?.id);
        const row = data.tickets.find((t) => t.id === id);
        check(
          row?.inactive &&
            row.state === "claimed" &&
            row.version === candidate.version &&
            !seen.has(id),
          "Assignment changed. Reload.",
        );
        seen.add(id);
        db.prepare("UPDATE tickets SET state='open',owner='',updated=? WHERE id=?").run(now, id);
        db.prepare("DELETE FROM claims WHERE ticket=?").run(id);
        db.prepare("INSERT INTO events(ticket,at,who,action,text) VALUES(?,?,?,?,?)").run(
          id,
          now,
          actor,
          "work/release",
          "Inactive worker released",
        );
      }
      return { ticket: "work", text: "Released " + seen.size + " inactive assignments" };
    }
    const name = () => field(input.name, 180);
    const project = () => {
      const game = field(input.game, 24);
      check(/^[a-z][a-z0-9-]*$/.test(game), "Invalid project");
      return game;
    };
    if (operation === "sprint") {
      if (input.action === "new") {
        const result = db
          .prepare("INSERT INTO sprints(name,created,state) VALUES(?,?,?)")
          .run(name(), now, data.sprints.some((s) => s.state === "active") ? "planned" : "active");
        return { ticket: "sprint-" + result.lastInsertRowid, text: name() };
      }
      const sprint = data.sprints.find((s) => s.id === input.sprint);
      check(
        sprint && sprint.state === input.expected && sprint.state !== "closed",
        "Sprint changed. Reload.",
      );
      const next = input.action;
      check(next === "closed" || next === "active" || next === "planned", "Invalid sprint state");
      if (next === "closed") db.prepare("DELETE FROM sprint_items WHERE sprint=?").run(sprint.id);
      db.prepare("UPDATE sprints SET state=? WHERE id=?").run(next, sprint.id);
      return { ticket: "sprint-" + sprint.id, text: sprint.name + " · " + next };
    }
    const id = key(input.id);
    const run = (sql: string, ...args: (string | number)[]) => db.prepare(sql).run(...args);
    const event = (text: string) => ({ ticket: id, text });
    if (operation === "create" || operation === "group") {
      check(
        !db
          .prepare(
            "SELECT id FROM tickets WHERE id=? COLLATE NOCASE UNION SELECT id FROM groups WHERE id=? COLLATE NOCASE",
          )
          .get(id, id),
        "ID already exists",
      );
      if (operation === "group") {
        run(
          "INSERT INTO groups(id,game,name,depends,priority,priority_by) VALUES(?,?,?,?,?,?)",
          id,
          project(),
          name(),
          JSON.stringify(dependencies(input.depends ?? [])),
          priority(input.priority ?? 0),
          actor,
        );
        return event(name());
      }
      run(
        "INSERT INTO tickets(id,title,game,created,updated) VALUES(?,?,?,?,?)",
        id,
        field(input.title, 240),
        project(),
        now,
        now,
      );
    }
    const t = data.tickets.find((row) => row.id.toUpperCase() === id);
    if (operation !== "create") {
      check(
        t && t.id === id && input.version === t.version,
        "Conflict. Reload and compare your changes.",
      );
      check(!t.owner || t.owner === actor, "Owned by another worker");
      check(
        !t.chat && !db.prepare("SELECT 1 FROM claims WHERE ticket=?").get(id),
        "Worker already assigned",
      );
    }
    if (operation === "create" || operation === "edit") {
      check(!t || ["open", "claimed", "blocked"].includes(t.state), "Cannot edit this ticket");
      const grp = input.grp ? key(input.grp) : "";
      check(
        !grp || data.groups.some((g) => g.id === grp && g.game === (t?.game ?? input.game)),
        "Unknown group for project",
      );
      const deps = dependencies(input.depends ?? []);
      check(!deps.includes(id) && (!grp || !deps.includes(grp)), "Circular dependency");
      const p = priority(input.priority);
      run(
        "UPDATE tickets SET title=?,body=?,done_when=?,grp=?,depends=?,updated=? WHERE id=?",
        field(input.title, 240),
        field(input.body, 50000, true),
        field(input.done_when, 10000, true),
        grp,
        JSON.stringify(deps),
        now,
        id,
      );
      if (t && p !== t.priority)
        check(hosts.get(db)?.canSetPriority(db, id, actor), "Priority is protected");
      if (p !== t?.priority)
        run("UPDATE tickets SET priority=?,priority_by=? WHERE id=?", p, actor, id);
      return event(field(input.title, 240));
    }
    check(t, "Missing ticket");
    switch (operation) {
      case "move": {
        check(t.state === "open" || t.state === "claimed", "Cannot move this ticket");
        const sprint = input.sprint;
        if (sprint === 0) run("DELETE FROM sprint_items WHERE item=?", id);
        else {
          check(
            typeof sprint === "number" &&
              data.sprints.some((s) => s.id === sprint && s.state !== "closed"),
            "Sprint unavailable",
          );
          const items = db
            .prepare(
              "SELECT item AS id FROM sprint_items WHERE sprint=? AND item<>? ORDER BY pos,item",
            )
            .all(sprint, id);
          const at = input.before ? items.findIndex((x) => x.id === input.before) : items.length;
          check(at >= 0, "Destination changed");
          items.splice(at, 0, { id });
          items.forEach((x, i) =>
            run(
              "INSERT OR REPLACE INTO sprint_items(item,sprint,pos) VALUES(?,?,?)",
              String(x.id),
              sprint,
              i + 1,
            ),
          );
        }
        return event(sprint ? "Sprint " + sprint : "Backlog");
      }
      case "claim":
      case "launch": {
        check(t.blockers.length === 0, "Blocked by " + t.blockers.join(", "));
        check(
          (t.state === "open" && !t.owner) ||
            (operation === "launch" && t.state === "claimed" && t.owner === actor),
          "Ticket unavailable",
        );
        run("UPDATE tickets SET state='claimed',owner=?,updated=? WHERE id=?", actor, now, id);
        if (operation === "launch") hosts.get(db)!.enqueue(db, id, actor);
        return event(operation === "launch" ? "Worker requested" : "Claimed");
      }
      case "release":
        check(t.state === "claimed" && t.owner === actor, "Only the owner can release");
        run("UPDATE tickets SET state='open',owner='',updated=? WHERE id=?", now, id);
        return event("Released");
      case "delete":
        check(t.state === "open" && !t.owner, "Only unowned open work can be removed");
        run("DELETE FROM sprint_items WHERE item=?", id);
        run("UPDATE tickets SET state='dropped',archived=2,updated=? WHERE id=?", now, id);
        return event("Removed");
      case "restore":
        check(
          t.state === "dropped" &&
            db.prepare("SELECT 1 FROM tickets WHERE id=? AND archived=2").get(id),
          "Not removed",
        );
        run("UPDATE tickets SET state='open',archived=0,updated=? WHERE id=?", now, id);
        return event("Restored to backlog");
      case "attach": {
        check(t.state === "open" || t.state === "claimed", "Ticket unavailable");
        const ref = field(input.ref, 500);
        const url = new URL(ref);
        check(url.protocol === "https:" && !url.username && !url.password, "Use an HTTPS link");
        db.exec(
          "CREATE TABLE IF NOT EXISTS work_links(ticket TEXT,ref TEXT,PRIMARY KEY(ticket,ref))",
        );
        run("INSERT INTO work_links VALUES(?,?)", id, ref);
        return event("Link attached");
      }
    }
  },
}));
export default operations;
