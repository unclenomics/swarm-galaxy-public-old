import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { resolve, basename } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { inspect } from "../../../../../../server/src/galaxy/board/operations/operations.ts";
import { names } from "../../../../../../../packages/contracts/src/galaxy/board/operations/index.ts";
const dir = resolve(
  import.meta.dirname,
  "../../../../../dist-board",
  process.platform + "-" + process.arch,
);
const { createBoardHost } = await import(pathToFileURL(resolve(dir, "authority/host.mjs")).href);
const db = new DatabaseSync(":memory:");
db.exec("CREATE TABLE events(ticket,at,who,action,text)");
const write = createBoardHost(db);
const session = {
  actor: "sample",
  paired: true,
  authority: true,
  grants: new Set([...names, "read"].map((x) => "operations/" + x)),
};
const run = (operation, input, requestId = crypto.randomUUID(), user = session) =>
  write(user, { feature: "operations", operation, requestId, input });
const read = () => inspect(db, session);
for (const change of [
  { paired: false },
  { authority: false },
  { actor: "" },
  { grants: new Set() },
]) {
  const invalid = { ...session, ...change };
  assert.throws(() => run("request", "restart", "bad", invalid), /denied/);
  assert.throws(() => inspect(db, invalid), /denied/);
}
run("settings", 9);
run("settings", 51);
assert.equal(read().floor, 9);
run("end-date", "2030-02-29");
assert.equal(read().expiry, "");
run("end-date", "2032-02-29");
assert.equal(read().expiry, "2032-02-29");
run("request", "restart");
run("restart", 1);
run("approve", "1:0");
run("approve", "1:0");
run("restart", 1);
assert.equal(read().restarts, 0);
run("approve", "1:1");
run("ship", 1);
assert.equal(read().build, 17);
run("restart", 1, "once");
run("restart", 1, "once");
assert.equal(read().restarts, 1);
assert.equal(inspect(db, { ...session, actor: "other" }).restarts, 0);
run("request", "ship");
run("cancel", 2);
run("request", "ship");
run("approve", "2:0");
run("ship", 3);
assert.equal(read().build, 17);
run("approve", "3:0");
run("ship", 3);
assert.equal(read().build, 18);
run("request", "prune");
assert.equal(read().pending, null);
run("scan", null);
run("request", "prune");
run("approve", "4:0");
run("prune", 4);
assert.ok(read().cleaned);
run("request", "PRIVATE_MARKER");
run("draft", "PRIVATE_MARKER");
run("release", "different");
assert.equal(read().released, "");
assert.doesNotMatch(
  JSON.stringify([read().audit, db.prepare("SELECT text FROM events").all()]),
  /PRIVATE_MARKER/,
);
db.close();
const browser = await chromium.launch({ executablePath: process.env.BOARD_TEST_CHROMIUM });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://preview.invalid") {
      errors.push("network");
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
  await page.goto("https://preview.invalid/index.html");
  await page.getByRole("tab", { name: "Operations" }).press("Enter");
  const root = page.locator(".ops");
  const click = (name) => root.getByRole("button", { name, exact: true }).click();
  let index = 0;
  async function check(text) {
    await root.getByText(text, { exact: false }).first().waitFor();
    assert.ok(await root.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    if (process.argv[2])
      await page.screenshot({ path: resolve(process.argv[2], "step" + index++ + ".png") });
  }
  await check("Delayed");
  await click("Refresh");
  await check("Updated");
  await click("Analysis");
  await page.getByLabel("Metric").selectOption("Efficiency");
  await check("91%");
  await click("Settings");
  await page.getByLabel("Fuel floor (%)", { exact: true }).fill("10");
  await click("Save Fuel floor (%)");
  await check("Saved");
  await click("Context");
  await click("Verify recovery");
  await root.locator("summary").click();
  await check("Recovery guide");
  await click("Patch Notes");
  await click("Save draft");
  await check("Saved · draft");
  await click("Controls");
  await click("Request restart");
  await click("Run restart");
  await check("Denied");
  await click("Approve step 1");
  await check("1 of 2");
  await click("Approve step 2");
  await check("2 of 2");
  await click("Run restart");
  await check("Simulated · restart");
  assert.match(await root.innerText(), /Denied · restart/);
  await click("Settings");
  assert.equal(await page.getByLabel("Fuel floor (%)", { exact: true }).inputValue(), "10");
  assert.deepEqual(errors, []);
  console.log(
    "PASS",
    process.platform,
    "isolated authority, actor separation, replay, validation, approvals, redaction, health, analysis, settings, context, notes, controls at 1280x800",
  );
} finally {
  await browser.close();
}
