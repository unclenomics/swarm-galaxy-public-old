import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { sample, sandbox } from "../../../../../../../apps/server/src/galaxy/board/work/check.mjs";

// Run with Node 24+, esbuild, React and Playwright Chromium. No server or network.
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const { build } = require("esbuild");
const db = new DatabaseSync(":memory:");
sample(db);
const api = sandbox(db);
api.bind();
api.send("create", {
  id: "QA-2",
  game: "demo",
  title: "Await sample delivery",
  depends: ["QA-1"],
  priority: 3,
  body: "",
  done_when: "",
});
const output = await build({
  stdin: {
    contents: `
import {createRoot} from "react-dom/client";
import {WorkConnection,WorkPanel} from "./panel.tsx";
const api={read:window.read, send:window.send, openChat:window.openThread};
createRoot(document.querySelector("main")).render(<WorkConnection.Provider value={api}><WorkPanel snapshot={{tickets:[]}} notify={message=>document.querySelector("output").textContent=message}/></WorkConnection.Provider>)
`,
    loader: "tsx",
    resolveDir: fileURLToPath(new URL(".", import.meta.url)),
  },
  nodePaths: (process.env.NODE_PATH ?? "")
    .split(process.platform === "win32" ? ";" : ":")
    .filter(Boolean),
  jsx: "automatic",
  bundle: true,
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
  outdir: "out",
  write: false,
});
const browser = await chromium.launch(
  process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
);
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(3500);
  await page.route("**/*", (route) => route.abort());
  await page.route("https://example.test/", (route) =>
    route.fulfill({ contentType: "text/html", body: "<html></html>" }),
  );
  await page.goto("https://example.test/");
  let thread;
  await page.exposeFunction("read", api.read);
  await page.exposeFunction("send", api.send);
  await page.exposeFunction("openThread", (value) => {
    thread = value;
  });
  await page.setContent(
    `<style>:root{--background:#17191e;--foreground:#eef2f7;--border:#48505e;--ring:#91caff;--muted:#253245;--primary:#b4d6ff;--primary-foreground:#162331}*{box-sizing:border-box}body{font:16px system-ui;background:var(--background);color:var(--foreground);padding:16px}button,input,textarea,select{font:inherit}output{float:right}h2,h3,p{margin:0}</style><output></output><header>Isolated workspace · Synthetic data · Simulated worker</header><main></main>`,
  );
  for (const f of output.outputFiles)
    if (f.path.endsWith(".css")) await page.addStyleTag({ content: f.text });
    else await page.addScriptTag({ content: f.text });
  const button = (name) => page.getByRole("button", { name, exact: typeof name === "string" });
  const click = async (name) => {
    await button(name).click();
    await page.locator("fieldset.columns:enabled").waitFor();
  };
  const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value);
  await click(/QA-2/);
  assert(await button("Launch worker").isDisabled());
  await click("New sprint");
  await fill("Name", "Spring cleanup");
  await click("Create sprint");
  await click("New ticket");
  await fill("Ticket ID", "QA-1");
  await fill("Project", "demo");
  await fill("Title", "Organize samples");
  await fill("Description", "Sort the sample collection by arrival date.");
  await fill("Done when", "Each sample has a dated label.");
  await click("Create ticket");
  await fill("Title", "Conflicting change");
  api.send("edit", {
    ...api.read().tickets.find((t) => t.id === "QA-1"),
    title: "Saved by another editor",
  });
  await click("Save changes");
  await page.getByRole("alert").filter({ hasText: "Conflict" }).waitFor();
  assert.equal(await page.getByLabel("Title", { exact: true }).inputValue(), "Conflicting change");
  await click("Reload");
  await page.locator("input[name=title]").evaluate((el) => el.blur());
  await page.getByText("Saved by another editor", { exact: true }).waitFor();
  assert.equal(
    await page.getByLabel("Title", { exact: true }).inputValue(),
    "Saved by another editor",
  );
  await fill("Title", "Label the sample collection");
  await click("Save changes");
  await page.locator("select[name=sprint]").selectOption("1");
  await click("Move");
  assert.equal(api.read().tickets.find((t) => t.id === "QA-1").sprint, 1);
  await click("Remove");
  await click("Restore");
  await click("Claim");
  await click("Launch worker");
  await click("Open worker chat");
  assert.equal(thread, "sample-thread");
  await page.getByLabel("View work").selectOption("all");
  await page.locator("summary").click();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (process.argv[2]) await page.screenshot({ path: process.argv[2], fullPage: true });
  await page.setViewportSize({ width: 640, height: 800 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  console.log(
    "PASS · production panel bundle, blocked launch, create, edit, sprint move, remove, restore, claim, simulated launch, chat, 1280 and 640 widths",
  );
} finally {
  await browser.close();
  db.close();
}
