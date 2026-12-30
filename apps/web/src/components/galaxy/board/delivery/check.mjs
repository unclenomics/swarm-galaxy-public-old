import { chromium } from "playwright";
import { resolve, basename } from "node:path";
import assert from "node:assert/strict";
const dir = resolve(
  import.meta.dirname,
  "../../../../../dist-board",
  process.platform + "-" + process.arch,
);
const output = process.argv[2];
import { DatabaseSync } from "node:sqlite";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fixtures } from "../../../../../../server/src/galaxy/board/delivery/fixtures.mjs";
import {
  initialize,
  manifest,
  operations,
  archive,
  stage,
  digest,
  inspect,
} from "../../../../../../server/src/galaxy/board/delivery/operations.ts";
import { update } from "../../../../../../server/src/galaxy/board/delivery/launcher.ts";
import { createWriter } from "../../../../../../server/src/galaxy/board/writer.ts";
import {
  targets,
  steps,
} from "../../../../../../../packages/contracts/src/galaxy/board/delivery/index.ts";

const root = mkdtempSync(resolve(tmpdir(), "delivery-"));
const db = new DatabaseSync(":memory:");
db.exec("CREATE TABLE events(ticket,at,who,action,text)");
const files = fixtures(root);
const keys = targets.map(() =>
  generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
  }),
);
const pins = {},
  initial = {};
for (const [i, target] of targets.entries()) {
  pins[target] = keys[i].publicKey;
  const bytes = files[i * 2];
  initial[target] = {
    revision: "0".repeat(40),
    serial: i ? 1 : 12,
    digest: digest(bytes),
    size: bytes.length,
  };
}
initialize(db, pins, initial);
const session = {
  actor: "preview",
  paired: true,
  authority: true,
  grants: new Set([...steps, "read"].map((s) => "delivery/" + s)),
};
let offline = false;
const write = createWriter(
  db,
  operations(() => offline),
);
function command(operation, input, fail) {
  const { target } = input;
  const i = targets.indexOf(target);
  const before = inspect(db, session, target);
  if (operation === "build" || operation === "rollback") {
    const bytes = files[i * 2 + (operation === "build" ? 1 : 0)];
    archive(db, target, bytes);
    const item = { digest: digest(bytes), serial: before.active.serial + 1, size: bytes.length };
    if (operation === "build") Object.assign(input, item);
    const line = manifest(target, item);
    stage(
      db,
      target,
      item.serial,
      line + "\n" + sign("sha256", Buffer.from(line), keys[i].privateKey).toString("base64"),
    );
  }
  offline = operation === "publish" && fail;
  write(session, { operation, input, feature: "delivery", requestId: crypto.randomUUID() });
  const after = inspect(db, session, target);
  if (after.active.serial !== before.active.serial) assert.ok(update(db, session, target, root));
  return after;
}
const browser = await chromium.launch({ executablePath: process.env.BOARD_TEST_CHROMIUM });
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    recordVideo: output ? { dir: output, size: { width: 1280, height: 800 } } : undefined,
  });
  page.setDefaultTimeout(3500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://preview.invalid") return route.abort();
    return route.fulfill({
      path: resolve(
        dir,
        url.pathname.startsWith("/assets/") ? "assets" : "",
        basename(url.pathname),
      ),
    });
  });
  await page.exposeFunction("portableFixture", command);
  await page.goto("https://preview.invalid/index.html");
  await page.getByRole("tab", { name: "Build & Publish" }).click();
  const button = (name) => page.getByRole("button", { name, exact: true });
  async function click(name) {
    await button(name).click();
    if (output) await page.waitForTimeout(850);
  }
  if (output) await page.screenshot({ path: resolve(output, "panel.png") });
  await click("Schedule next run");
  await click("Run scheduled build");
  assert.equal(await button("Publish to fixture").count(), 0);
  await click("Verify artifact");
  await click("Approve update 13");
  await page.getByLabel("Simulate publisher outage").check();
  await click("Publish to fixture");
  await button("Windows · Update 12").waitFor();
  await click("Retry publication");
  await button("Windows · Update 13").waitFor();
  await click("Prepare rollback to 00000000");
  await click("Verify artifact");
  await click("Approve update 14");
  await click("Publish to fixture");
  await click("Steam Deck · Update 1");
  await click("Build");
  await click("Verify artifact");
  await click("Approve update 2");
  await click("Publish to fixture");
  await button("Steam Deck · Update 2").waitFor();
  await button("Windows · Update 14").waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
  assert.equal(inspect(db, session, "windows-x64").active.digest, initial["windows-x64"].digest);
  assert.equal(inspect(db, session, "linux-x64").active.serial, 2);
  await page.close();
  console.log("1280x800 offline preview passed both channels, failed publish, retry and rollback");
} finally {
  await browser.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
}
