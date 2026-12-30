import * as NodeAssert from "node:assert/strict";
import { chromium } from "playwright";

import * as NodePath from "node:path";
const dir = NodePath.resolve(
  import.meta.dirname,
  "../../../../../dist-board",
  process.argv[3] ?? "win32-x64",
);
const browser = await chromium.launch({ executablePath: process.env.BOARD_TEST_CHROMIUM });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", () => errors.push("page"));
  page.on("console", (msg) => {
    if (msg.type() === "error" || /bearer|authorization|token/i.test(msg.text()))
      errors.push("console");
  });
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://preview.invalid") {
      errors.push("network");
      return route.abort();
    }
    return route.fulfill({
      path: NodePath.resolve(
        dir,
        url.pathname.startsWith("/assets/") ? "assets" : "",
        NodePath.basename(url.pathname),
      ),
    });
  });
  await page.goto("https://preview.invalid/index.html");
  const button = (name) => page.getByRole("button", { name, exact: true });
  const select = (name, value) =>
    page.getByRole("combobox", { name, exact: true }).selectOption({ label: value });
  const panel = page.getByRole("tabpanel", { name: "Providers" });
  const visible = (text) => panel.getByText(text, { exact: true }).first().waitFor();
  await page.getByRole("tab", { name: "Providers" }).focus();
  await page.keyboard.press("Enter");
  await button("Start simulation").click();
  await visible("Nova Pro");
  for (const condition of ["Exhausted", "Sign-in expired", "Off"]) {
    await select("Condition", condition);
    await visible("Echo Pro");
    NodeAssert.equal(await panel.getByText("Nova Pro", { exact: true }).count(), 0);
    await select("Ticket", "QA-4");
    await visible("Nova Pro");
    await select("Ticket", "None");
  }
  await select("Condition", "Normal");
  await select("Ticket", "QA-1");
  await select("Assigned tier", "Expert");
  await visible("Nova Expert");
  await select("Ticket", "None");
  await button("Accounts").click();
  const first = panel.getByRole("article").first();
  const toggle = (name) => first.getByRole("switch", { name, exact: true }).click();
  await toggle("Link");
  await toggle("Link");
  await visible("Nova · Sign-in expired");
  await first.getByRole("button", { name: "Sign in" }).click();
  await toggle("Sharing");
  await toggle("Power");
  await button("Routing").click();
  await visible("Echo Pro");
  NodeAssert.equal(await panel.getByText("Nova Pro", { exact: true }).count(), 0);
  await button("Control Room summary").click();
  await visible("QA-4 · Studio · Nova Pro · Running");
  await button("Spend & context").click();
  await first.getByRole("combobox", { name: "Spending", exact: true }).selectOption("Average");
  await toggle("Sync spending");
  await first.getByRole("button", { name: "Use detected" }).click();
  await first.getByRole("button", { name: "Sync context" }).click();
  NodeAssert.equal(await panel.getByRole("spinbutton").last().inputValue(), "64");
  await button("Models").click();
  await panel.getByRole("switch").first().click();
  await button("Routing").click();
  await select("Ticket", "QA-4");
  await page.keyboard.press("Tab");
  NodeAssert.ok(await page.locator(":focus-visible").count());
  for (const width of [1280, 800, 390]) {
    await page.setViewportSize({ width, height: 800 });
    NodeAssert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await button("Exit simulation").click();
  await button("Start simulation").click();
  await visible("Nova Pro");
  await select("Condition", "Exhausted");
  await visible("Echo Pro");
  await visible("Nova · Exhausted");
  NodeAssert.doesNotMatch(await panel.innerText(), /bearer|authorization|token/i);
  NodeAssert.deepEqual(errors, []);
  if (process.argv[2]) await page.screenshot({ path: process.argv[2] });
  console.log("Passed offline Chromium interactions, keyboard and width checks");
} finally {
  await browser.close();
}
