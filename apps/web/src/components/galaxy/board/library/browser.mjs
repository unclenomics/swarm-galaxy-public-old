import { fixture } from "../../../../../../server/src/galaxy/board/library/check.mjs";
import * as NodeChildProcess from "node:child_process";
import * as NodeModule from "node:module";
import * as NodeAssert from "node:assert/strict";
import { chromium } from "playwright";
const { build } = NodeModule.createRequire(import.meta.url)("esbuild");

const video = NodeChildProcess.execFileSync("ffmpeg", [
  "-loglevel",
  "error",
  "-f",
  "lavfi",
  "-i",
  "testsrc2=size=480x270:rate=24:duration=2",
  "-c:v",
  "libvpx",
  "-f",
  "webm",
  "pipe:1",
]);
const api = fixture(video);
const bundle = await build({
  stdin: {
    resolveDir: import.meta.dirname,
    loader: "tsx",
    contents: `
import {initializeGT} from "gt-react/testing";
import {GTProvider} from "gt-react";
initializeGT({defaultLocale:"en"});
import {createRoot} from "react-dom/client";
import panel,{LibraryConnection} from "./panel.tsx";
const port={read:window.readDesk,send:window.sendDesk,restore:window.restoreDesk,play:async id=>new Blob([Uint8Array.from(atob(await window.playDesk(id)),c=>c.charCodeAt(0))],{type:"video/webm"})};
createRoot(document.querySelector("main")).render(<GTProvider><LibraryConnection.Provider value={port}><panel.View/></LibraryConnection.Provider></GTProvider>);
`,
  },
  bundle: true,
  jsx: "automatic",
  minify: true,
  write: false,
  outdir: "out",
  define: { "process.env.NODE_ENV": '"production"' },
});
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(4500);
  await page.route("**/*", (route) =>
    route.request().url() === "https://preview.invalid/"
      ? route.fulfill({ contentType: "text/html", body: "<main></main>" })
      : route.abort(),
  );
  await page.goto("https://preview.invalid/");
  await page.exposeFunction("readDesk", api.port.read);
  await page.exposeFunction("sendDesk", api.port.send);
  await page.exposeFunction("restoreDesk", api.port.restore);
  await page.exposeFunction("playDesk", async (id) => {
    const restored = Buffer.from(await (await api.port.play(id)).arrayBuffer());
    NodeAssert.deepEqual(restored, video);
    return restored.toString("base64");
  });
  await page.addStyleTag({
    content:
      "*{box-sizing:border-box}body{color-scheme:dark;--background:#16191f;--muted:#283449;--foreground:#eff6ff;--muted-foreground:#b4c6dd;--border:#485363;--ring:#88bbff;color:var(--foreground);background:var(--background);font:16px system-ui;padding:20px}button,input,textarea,select{font:inherit}h2,h3{margin:0}" +
      bundle.outputFiles.find((f) => f.path.endsWith(".css")).text,
  });
  await page.addScriptTag({ content: bundle.outputFiles.find((f) => f.path.endsWith(".js")).text });
  const click = (name) => page.getByRole("button", { name, exact: true }).click();
  await page.getByRole("button", { name: "Plan", exact: true }).focus();
  await page.keyboard.press("Tab");
  NodeAssert.equal(await page.evaluate(() => document.activeElement.textContent), "Ideas");
  await click("New plan");
  await page.getByLabel("Title").fill("Harbor launch");
  await page.getByLabel("Project").fill("demo");
  await page.getByLabel("Brief").fill("Show the approach from the water.");
  await page.getByLabel("Done when").fill("The lighthouse is visible.");
  await page.getByLabel("Harbor approach").check();
  await click("Preview plan");
  await page.getByText("The lighthouse is visible.").waitFor();
  NodeAssert.equal(api.read().stories.length, 0);
  await click("Save idea");
  await click("Marketing");
  await page.getByLabel("Change stage").selectOption("Planned");
  await click("Create ticket");
  await page.getByText(/Ticket IDEA-/).waitFor();
  NodeAssert.equal(api.read().stories[0].stage, "Planned");
  await click("Videos");
  await page.getByLabel("Search library").fill("Lost");
  await page.getByText(/Media missing/).waitFor();
  await page.getByLabel("Search library").fill("Harbor");
  await click("Restore video");
  await click("Open player");
  await page.locator("video").evaluate(async (v) => {
    await v.play();
  });
  await page.waitForFunction(() => document.querySelector("video")?.currentTime > 0.3);
  if (process.argv[2]) await page.screenshot({ path: process.argv[2], fullPage: true });
  await page.waitForFunction(() => document.querySelector("video")?.ended);
  NodeAssert.equal(api.restores(), 1);
  for (const width of [1280, 640]) {
    await page.setViewportSize({ width, height: 800 });
    NodeAssert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  console.log(
    "PASS: plan preview, attachment, stage, conversion, search, missing, restore and complete video playback at 1280x800, narrow layout.",
  );
} finally {
  await browser.close();
  api.db.close();
}
