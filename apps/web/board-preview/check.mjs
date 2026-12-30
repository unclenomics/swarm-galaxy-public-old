import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright";
import { strict as assert } from "node:assert";
import { resolve, basename } from "node:path";
import { readFile } from "node:fs/promises";

const dir = resolve(import.meta.dirname, "../dist-board", process.platform + "-" + process.arch);
const manifest = JSON.parse(await readFile(resolve(dir, "launcher.json"), "utf8"));
assert.equal(manifest.updates, false);
assert.equal(manifest.profile, "preview");
const { createBoardHost } = await import(pathToFileURL(resolve(dir, manifest.host)).href);
const db = new DatabaseSync(":memory:");
const run = createBoardHost(db);
assert.throws(
  () => run({ paired: false, authority: false }, { feature: "unknown", operation: "write" }),
  /Access denied/,
);
db.close();
const browser = await chromium.launch({ executablePath: process.env.BOARD_TEST_CHROMIUM });
try {
  for (const width of [1280, 1920]) {
    const page = await browser.newPage({
      viewport: { width, height: width === 1280 ? 800 : 1080 },
    });
    const errors = [];
    page.setDefaultTimeout(5000);
    page.on("pageerror", (e) => {
      errors.push(e.message);
      console.error(e.message);
    });
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== "https://preview.invalid") {
        errors.push("Unexpected external request");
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
    await page.goto("https://preview.invalid/" + manifest.entry);
    const search = page.getByRole("searchbox");
    assert.ok((await search.boundingBox()).height >= 44);
    await search.fill("offline");
    assert.equal(await page.getByRole("listitem").count(), 1);
    await page.getByRole("tab", { name: "Tickets" }).press("ArrowRight");
    await page.getByText("Tickets by status").waitFor();
    assert.equal(await page.locator(":focus").innerText(), "Overview");
    assert.equal(await page.locator("dd").first().innerText(), "2");
    await page.reload();
    await page.getByText("Tickets by status").waitFor();
    await page.getByRole("tab", { name: "Overview" }).press("Home");
    await search.fill("");
    assert.equal(await page.getByRole("listitem").count(), 4);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
    if (process.argv[2] && width === 1280) await page.screenshot({ path: process.argv[2] });
    await page.close();
    console.log(
      width,
      "search, keyboard navigation, totals, restored selection, offline isolation passed",
    );
  }
} finally {
  await browser.close();
}
