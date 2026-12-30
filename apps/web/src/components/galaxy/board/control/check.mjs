import { chromium } from "playwright";
import assert from "node:assert/strict";
import { resolve, basename } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { initializeRoom } from "../../../../../../server/src/galaxy/board/control/operations.ts";
import { inspect } from "../../../../../../server/src/galaxy/board/control/inspect.ts";
import { sample } from "./simulation.ts";
const dir = resolve(
  import.meta.dirname,
  "../../../../../dist-board",
  process.platform + "-" + process.arch,
);
const { createBoardHost } = await import(pathToFileURL(resolve(dir, "authority/host.mjs")).href);
const db = new DatabaseSync(":memory:");
db.exec("CREATE TABLE events(ticket,at,who,action,text)");
initializeRoom(db, sample());
const run = createBoardHost(db);
const session = {
  actor: "demo",
  paired: true,
  authority: true,
  grants: new Set(
    ["launch", "launch-auto", "pause", "resume", "slot-types", "gravity", "quickstart"].map(
      (x) => "control/" + x,
    ),
  ),
};
function apply(operation, input, requestId = crypto.randomUUID()) {
  return run(session, { feature: "control", operation, input, requestId });
}
assert.throws(() => inspect(db, session, { view: "solar-systems" }), /denied/);
session.grants.add("control/read");
assert.deepEqual(
  inspect(db, session, { view: "solar-systems" }),
  inspect(db, session, { view: "galaxy/solar-systems" }),
);
const term = { view: "slot-terminal", seat: "D1", thread: "demo" };
assert.throws(() => inspect(db, session, term), /denied/);
session.grants.add("control/slot-terminal");
assert.equal(inspect(db, session, { ...term, thread: "missing" }).state, "unlinked");
assert.equal(inspect(db, session, term).state, "linked");
const launch = { revision: 1, seat: "D2", task: "QA-2", provider: "Nova" };
assert.throws(
  () =>
    run({ ...session, paired: false }, { feature: "control", operation: "launch", input: launch }),
  /denied/,
);
for (const seat of ["SD1", "D1", "missing"])
  assert.throws(() => apply("launch", { ...launch, seat }));
assert.throws(() => apply("launch", { ...launch, provider: "Echo" }));
assert.equal(apply("launch", launch, "once"), apply("launch", launch, "once"));
assert.throws(() => apply("launch", launch), /changed/);
assert.throws(() => apply("pause", { revision: 2, seat: "D1", thread: "other" }));
apply("pause", { revision: 2, seat: "D1", thread: "demo" });
assert.equal(inspect(db, session, { view: "pause" })[0].task, "QA-1");
apply("resume", { revision: 3, seat: "D1", thread: "demo" });
apply("slot-types", { revision: 4, seat: "D1", mode: "Off" });
apply("gravity", { revision: 5, enabled: true });
assert.equal(inspect(db, session, { view: "quickstart", task: "QA-3" }).seats[0], "L1");
apply("quickstart", { revision: 6, task: "QA-3", provider: "Nova" });
assert.equal(db.prepare("SELECT count(*) AS n FROM events").get().n, 6);
db.close();
const browser = await chromium.launch({ executablePath: process.env.BOARD_TEST_CHROMIUM });
try {
  const record = process.argv[2];
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    recordVideo: record ? { dir: record, size: { width: 1280, height: 800 } } : undefined,
  });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://preview.invalid") {
      errors.push("Network");
      return route.abort();
    }
    return route.fulfill({
      path: resolve(
        dir,
        url.pathname.startsWith("/assets/") ? "assets" : "",
        basename(url.pathname),
      ),
    });
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const hold = async () => {
    if (record) await page.waitForTimeout(1150);
  };
  await page.goto("https://preview.invalid/index.html");
  await page.getByRole("tab", { name: "Control Room" }).click();
  await button("Start simulation").click();
  await button("D1 Busy").waitFor();
  const fits = () =>
    page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll("section,aside")].every(
        (el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
      ),
    );
  assert.equal(await page.locator("iframe").count(), 0);
  if (record) await page.screenshot({ path: resolve(record, "well.png") });
  assert.ok(
    await fits(),
    JSON.stringify(
      await page.evaluate(() =>
        Array.from(document.querySelectorAll("section,aside"), (e) => [
          e.className,
          e.scrollHeight,
          e.clientHeight,
          e.scrollWidth,
          e.clientWidth,
        ]),
      ),
    ),
  );
  await hold();
  const map = page.getByRole("group", { name: "Galaxy map" });
  const box = await map.boundingBox();
  await page.mouse.move(box.x + 40, box.y + 80);
  await page.mouse.down();
  await page.mouse.move(box.x + 130, box.y + 80, { steps: 18 });
  await page.mouse.up();
  assert.match(await page.locator(".well-plane").getAttribute("style"), /90px/);
  await hold();
  await button("Focus Desktop").click();
  await button("D1 Busy").focus();
  const progress = page.locator("progress");
  const before = await progress.getAttribute("value");
  await page.waitForFunction(
    (value) => document.querySelector("progress").getAttribute("value") !== value,
    before,
  );
  assert.equal(await page.locator(":focus").innerText(), "D1");
  await button("Pause").click();
  await button("D1 Paused").waitFor();
  await hold();
  await button("Resume").click();
  await button("D1 Busy").waitFor();
  await hold();
  await button("Reset view").click();
  await button("SD1 Offline").click();
  assert.ok(await button("Launch on SD1").isDisabled());
  await hold();
  await button("L2 Free").click();
  await hold();
  await button("Launch on L2").click();
  await button("L2 Busy").waitFor();
  assert.equal(await page.getByText("QA-2 assigned to L2").count(), 1);
  assert.ok(await fits());
  await hold();
  await hold();
  await button("Terminal").click();
  await page.getByText("QA-2 · Simulation · Running").waitFor();
  await button("Exit simulation").click();
  assert.deepEqual(errors, []);
  await page.close();
  if (record) console.log(await page.video().path());
  console.log(
    "PASS",
    process.platform,
    "authority, replay, leases, pan, focus across updates, pause/resume, offline, launch, 1280x800",
  );
} finally {
  await browser.close();
}
