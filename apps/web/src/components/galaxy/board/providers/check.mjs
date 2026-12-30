import * as NodeAssert from "node:assert/strict";
import * as NodeSqlite from "node:sqlite";
import { sample } from "./simulation.ts";
import {
  health,
  posts,
  route,
  simulate,
  summary,
} from "../../../../../../../packages/contracts/src/galaxy/board/providers/index.ts";
import { transition } from "../../../../../../../packages/contracts/src/galaxy/board/providers/transition.ts";
import mutations, {
  command,
  initializeProviders,
  inspect,
} from "../../../../../../server/src/galaxy/board/providers/operations.ts";
import { createWriter } from "../../../../../../server/src/galaxy/board/writer.ts";

const q = { machine: "Studio", task: "Build" };
const pick = (state, extra = {}) => route(state, { ...q, ...extra }).assignment?.model;
const start = sample();
NodeAssert.equal(pick(start), "Nova Pro");
NodeAssert.equal(pick(start, { machine: "Deck" }), "Echo Pro");
NodeAssert.equal(simulate(start, { ...q, machine: "All" }).length, 2);
for (const change of [
  { enabled: false },
  { remaining: 0 },
  { remaining: 9 },
  { verified: false },
  { linked: false },
  { allowed: [] },
]) {
  const f = sample();
  Object.assign(f.accounts[0], change);
  NodeAssert.equal(pick(f), "Echo Pro");
  NodeAssert.equal(pick(f, { ticket: "QA-4" }), "Nova Pro");
}
for (const [change, model, status, available] of [
  [{ remaining: 9 }, "Echo Pro", "Below reserve", false],
  [{ remaining: 10 }, "Nova Pro", "Ready", true],
  [{ remaining: 11 }, "Nova Pro", "Ready", true],
  [{ remaining: 0 }, "Echo Pro", "Exhausted", false],
  [{ remaining: 0, floor: 0 }, "Echo Pro", "Exhausted", false],
  [{ remaining: 1, floor: 0 }, "Nova Pro", "Ready", true],
]) {
  const b = sample();
  Object.assign(b.accounts[0], change);
  NodeAssert.equal(pick(b), model);
  NodeAssert.equal(pick(b, { ticket: "QA-4" }), "Nova Pro");
  NodeAssert.equal(health(b.accounts[0]), status);
  NodeAssert.deepEqual(summary(b)[0], {
    name: "Nova",
    available,
    remaining: b.accounts[0].remaining,
    status,
  });
}
const overflowBoundary = sample();
overflowBoundary.machines[0].overflow = true;
overflowBoundary.accounts[0].remaining = 10;
NodeAssert.equal(pick(overflowBoundary), "Nova Pro");
for (const a of overflowBoundary.accounts) a.remaining = 9;
NodeAssert.equal(pick(overflowBoundary), "Nova Pro Flex");
overflowBoundary.machines[0].overflow = false;
NodeAssert.equal(pick(overflowBoundary), undefined);
overflowBoundary.machines[0].overflow = true;
for (const a of overflowBoundary.accounts) {
  a.remaining = 0;
  a.floor = 0;
}
NodeAssert.equal(pick(overflowBoundary), "Nova Pro Flex");
overflowBoundary.machines[0].overflow = false;
NodeAssert.equal(pick(overflowBoundary), undefined);
const f = sample();
const studio = f.machines[0];
studio.level = "Low";
NodeAssert.equal(pick(f), "Orbit Pro");
studio.level = "Average";
NodeAssert.equal(pick(f), "Echo Pro");
f.accounts[2].enabled = false;
NodeAssert.equal(pick(f), "Nova Pro");
studio.overflow = true;
studio.level = "Low";
NodeAssert.equal(pick(f), "Echo Pro");
for (const a of f.accounts) a.remaining = 0;
NodeAssert.equal(pick(f), "Nova Pro Flex");
studio.overflow = false;
NodeAssert.equal(pick(f), undefined);
f.accounts[0].remaining = 100;
f.models.find((m) => m.id === "Nova Pro").enabled = false;
NodeAssert.equal(pick(f, { ticket: "QA-1", tier: "Core" }), undefined);
NodeAssert.equal(pick(f, { tier: "Core" }), "Nova Core");
f.accounts[2].enabled = true;
f.accounts[2].shared = true;
f.accounts[2].remaining = 100;
f.accounts[1].verified = false;
NodeAssert.equal(pick(f, { machine: "Deck" }), undefined);
NodeAssert.throws(() =>
  transition(start, "classify", { ticket: "QA-1", tier: "Core", revision: 1 }),
);
NodeAssert.throws(() =>
  transition(start, "classify", { ticket: "QA-4", task: "Draft", revision: 1 }),
);
NodeAssert.throws(() =>
  transition(start, "sign-in", { account: "Nova", unexpected: true, revision: 1 }),
);
const db = new NodeSqlite.DatabaseSync(":memory:");
db.exec("CREATE TABLE events(ticket,at,who,action,text)");
initializeProviders(db, start);
const session = {
  actor: "sample",
  authority: true,
  paired: true,
  grants: new Set(["providers/read", ...Object.values(posts).map((op) => "providers/" + op)]),
};
const run = process.argv[2]
  ? (await import(new URL(process.argv[2], import.meta.url))).createBoardHost(db)
  : createWriter(db, mutations);
const get = (path) => inspect(db, session, "/api/" + path, q);
const send = (path, input) =>
  run(
    session,
    command("/api/" + path, { ...input, revision: get("models").revision }, crypto.randomUUID()),
  );
NodeAssert.throws(() => inspect(db, { ...session, paired: false }, "/api/providers/health"));
NodeAssert.throws(() => get("providers/share"));
NodeAssert.throws(() => command("/api/models/simulate", {}, "test"));
NodeAssert.throws(() => command("/api/providers/power/other", {}, "test"));
const first = command(
  "/api/providers/power",
  { account: "Nova", enabled: false, revision: 1 },
  "one",
);
NodeAssert.throws(() => run({ ...session, grants: new Set() }, first));
NodeAssert.equal(run(session, first), run(session, first));
NodeAssert.throws(() => run(session, { ...first, requestId: "stale" }));
NodeAssert.equal(get("models/simulate")[0].assignment.model, "Echo Pro");
NodeAssert.equal(get("providers/power")[0].enabled, false);
send("providers/power", { account: "Nova", enabled: true });
send("providers/link", { account: "Nova", enabled: false });
send("providers/link", { account: "Nova", enabled: true });
NodeAssert.throws(() => send("providers/share", { account: "Nova", enabled: true }));
NodeAssert.equal(get("providers/health")[0].status, "Sign-in expired");
send("providers/sign-in", { account: "Nova" });
send("providers/share", { account: "Nova", enabled: true });
NodeAssert.equal(get("providers/link")[0].shared, true);
send("providers/refresh", { account: "Nova" });
NodeAssert.equal(get("providers/health")[0].remaining, 100);
send("providers/appearance", { account: "Nova", color: "Amber" });
NodeAssert.equal(get("providers/appearance")[0].color, "Amber");
send("models/classify", { ticket: "QA-1", tier: "Expert" });
send("models/classify", { ticket: "QA-1", task: "Draft" });
NodeAssert.equal(get("models").tickets[0].tier, "Expert");
NodeAssert.equal(get("models").tickets[0].task, "Draft");
send("models", { model: "Nova Pro", enabled: false });
NodeAssert.equal(get("models/simulate")[0].assignment.model, "Echo Pro");
send("spend", { machine: "Studio", level: "Low", synced: true, overflow: true });
NodeAssert.equal(get("spend").machines[1].level, "Low");
NodeAssert.equal(get("spend").machines[1].overflow, false);
send("model-context", { machine: "Studio", action: "probe" });
NodeAssert.equal(get("model-context")[0].context, 64);
send("model-context", { machine: "Deck", action: "save", context: 96 });
send("model-context", { machine: "Deck", action: "sync" });
NodeAssert.equal(get("model-context")[0].context, 96);
NodeAssert.equal(get("models/simulate")[0].assignment.model, "Nova Pro Flex");
NodeAssert.deepEqual(get("spend").history, start.history);
NodeAssert.deepEqual(get("models").tickets[2], start.tickets[2]);
NodeAssert.ok(
  db
    .prepare("SELECT text FROM events")
    .all()
    .every((e) => e.text === "Provider settings updated"),
);
db.close();
console.log(
  "Passed provider routes, permissions, retry, rank, quota, floor, restrictions, pinned work and history",
);
