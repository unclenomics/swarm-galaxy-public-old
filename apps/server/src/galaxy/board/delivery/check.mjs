import { fixtures } from "./fixtures.mjs";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWriter } from "../writer.ts";
import {
  operations,
  initialize,
  inspect,
  archive,
  stage,
  manifest,
  digest,
  validate,
} from "./operations.ts";
import { update, tray, startDeckTimer } from "./launcher.ts";
import {
  targets,
  steps,
} from "../../../../../../packages/contracts/src/galaxy/board/delivery/index.ts";

const root = mkdtempSync(join(tmpdir(), "private-preview-"));
const db = new DatabaseSync(":memory:");
db.exec("CREATE TABLE events(ticket,at,who,action,text)");
const pair = () =>
  generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
const keys = targets.map(pair);
const pins = Object.fromEntries(targets.map((t, i) => [t, keys[i].publicKey]));
const files =
  process.argv.length === 2 ? fixtures(root) : process.argv.slice(2).map((f) => readFileSync(f));
assert.equal(files.length, 4, "Pass two Windows packages and two Deck packages");
const item = (bytes, serial) => ({
  serial,
  revision: String(serial % 10).repeat(40),
  digest: digest(bytes),
  size: bytes.length,
});
const baselines = Object.fromEntries(targets.map((t, i) => [t, item(files[i * 2], i ? 1 : 12)]));
assert.throws(
  () => initialize(db, { ...pins, "linux-x64": pins["windows-x64"] }, baselines),
  /Separate/,
);
initialize(db, pins, baselines);
const session = {
  actor: "fixture",
  authority: true,
  paired: true,
  grants: new Set([...steps, "read"].map((x) => "delivery/" + x)),
};
let offline = false;
const run = createWriter(
  db,
  operations(() => offline),
);
try {
  for (const [i, target] of targets.entries()) {
    const initial = baselines[target];
    const bytes = files[i * 2 + 1];
    const next = item(bytes, initial.serial + 1);
    const offer = (a, key = i) => {
      const line = manifest(target, a);
      return (
        line + "\n" + sign("sha256", Buffer.from(line), keys[key].privateKey).toString("base64")
      );
    };
    const current = () => inspect(db, session, target);
    const command = (operation, input, requestId = crypto.randomUUID()) => ({
      feature: "delivery",
      operation,
      requestId,
      input: { target, version: current().version, ...input },
    });
    const action = (op, input) => run(session, command(op, input));
    const check = () => update(db, session, target, root);
    archive(db, target, files[i * 2]);
    archive(db, target, bytes);
    stage(db, target, initial.serial + 1, offer(next, 1 - i));
    assert.throws(() => validate(target, next, pins[target], offer(next), files[i * 2]), /changed/);
    const wrong = files[(1 - i) * 2];
    const bad = item(wrong, next.serial);
    assert.throws(() => validate(target, bad, pins[target], offer(bad), wrong), /platform/);
    assert.throws(() => run({ ...session, paired: false }, command("build", next)), /denied/);
    action("schedule", next);
    assert.throws(() => action("schedule", next));
    const build = command("build", next);
    assert.equal(run(session, build), run(session, build));
    assert.throws(() => action("approve", next));
    assert.throws(() => action("verify", next), /Untrusted/);
    stage(db, target, next.serial, offer(next));
    action("verify", next);
    assert.throws(() => action("publish", next), /approval/);
    assert.throws(() => run({ ...session, grants: new Set() }, command("approve", next)), /denied/);
    action("approve", next);
    offline = true;
    action("publish", next);
    offline = false;
    assert.deepEqual(current().active, initial);
    action("retry", next);
    assert.ok(check());
    assert.equal(check(), false);
    const rollback = { ...initial, serial: next.serial + 1 };
    stage(db, target, rollback.serial, offer(rollback));
    action("rollback", rollback);
    assert.throws(() => action("publish", rollback));
    for (const step of ["verify", "approve", "publish"]) action(step, rollback);
    assert.ok(check());
    const path = join(root, target, rollback.serial + (i ? ".AppImage" : ".zip"));
    assert.deepEqual(readFileSync(path), files[i * 2]);
    console.log(
      target,
      "signed update, wrong key, wrong platform, tamper, approval, retry, rollback passed",
    );
  }
  let task,
    delay,
    calls = 0;
  const stop = startDeckTimer(() => calls++, {
    setTimeout(fn, ms) {
      task = fn;
      delay = ms;
      return 1;
    },
    clearTimeout() {
      task = null;
    },
  });
  assert.equal(delay, 120000);
  task();
  assert.equal(delay, 900000);
  assert.equal(calls, 1);
  stop();
  assert.equal(task, null);
  const ticks = new Map();
  const jobs = Array.from({ length: 5 }, (_, i) => {
    const id = "job-" + i;
    ticks.set(id, 0);
    return setInterval(() => ticks.set(id, ticks.get(id) + 1), 50);
  });
  try {
    const workspace = { home: "fixture", jobs: [...ticks.keys()] };
    let probes = 0;
    const open = tray("fixture", async (signal) => {
      if (++probes === 1)
        return new Promise((resolve) => signal.addEventListener("abort", () => resolve(null)));
      return workspace;
    });

    const a = open();
    assert.equal(a, open());
    assert.equal(await a, workspace);
    assert.equal(probes, 2);
    assert.deepEqual((await open()).jobs, [...ticks.keys()]);
    assert.equal(ticks.size, 5);
    assert.ok([...ticks.values()].every((n) => n > 0));
    await assert.rejects(tray("other", async () => workspace)(), /Different/);
  } finally {
    jobs.forEach(clearInterval);
  }
  console.log(
    "Delayed tray probe, concurrent opens, same five job IDs, wrong home and Deck timer passed",
  );
} finally {
  db.close();
  rmSync(root, { recursive: true, force: true });
}
