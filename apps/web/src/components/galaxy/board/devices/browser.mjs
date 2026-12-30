import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { chromium } from "playwright";
import { build as viteBuild } from "vite";
import { createFakeDeckBackend } from "../../../../../../server/src/galaxy/board/devices/fakeBackend.ts";
import operations, {
  processPendingDeviceRequests,
} from "../../../../../../server/src/galaxy/board/devices/operations.ts";
import deckRoutes, {
  dispatchDeckRoutes,
} from "../../../../../../server/src/galaxy/board/devices/routes.ts";
import { createWriter } from "../../../../../../server/src/galaxy/board/writer.ts";

function parseArgs(argv) {
  let recordPath = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--record" && argv[i + 1]) {
      recordPath = NodePath.resolve(argv[i + 1]);
      i += 1;
    }
  }
  return { recordPath };
}

const { recordPath } = parseArgs(process.argv.slice(2));

const entrySource = `
import { initializeGT } from "gt-react/testing";
import { GTProvider } from "gt-react";
initializeGT({ defaultLocale: "en" });
import { createRoot } from "react-dom/client";
import DevicesProvider from "./connect.tsx";
import panel from "./panel.tsx";

const transport = {
  async request(method, path, body, headers) {
    const res = await window.__deckTransport(method, path, body, headers);
    if (res && res.__throw) throw new Error(res.message || "Network error");
    return res;
  },
};

const params = new URLSearchParams(location.search);
const unconnected = params.get("mode") === "unconnected";
const snapshot = { updatedAt: "", tickets: [] };
const notify = () => {};

createRoot(document.querySelector("#app")).render(
  <GTProvider>
    <div style={{ display: "grid", gap: "14px" }}>
      <DevicesProvider connected={!unconnected} transport={unconnected ? null : transport} pollActiveMs={300} pollIdleMs={500}>
        <panel.View snapshot={snapshot} notify={notify} />
      </DevicesProvider>
      <div data-chat-dock="">
        <label htmlFor="chat-composer" style={{ display: "block", fontSize: "13px", color: "#9db8d8", marginBottom: "6px" }}>
          Chat composer (must keep focus)
        </label>
        <textarea
          id="chat-composer"
          aria-label="Chat composer"
          rows={2}
          placeholder="Type a message..."
          style={{
            width: "100%",
            background: "#131c2b",
            color: "#e9efff",
            border: "1px solid #344459",
            borderRadius: "10px",
            padding: "8px 12px",
            font: "15px system-ui",
          }}
        />
      </div>
    </div>
  </GTProvider>,
);
`;

const tempBundleDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ge-10134-bundle-"));
const virtualEntry = NodePath.resolve(import.meta.dirname, "__devices_harness__.tsx").replace(
  /\\/g,
  "/",
);

let jsBundle = "";
let cssBundle = "";
try {
  await viteBuild({
    root: NodePath.resolve(import.meta.dirname, "../../../../.."),
    configFile: false,
    publicDir: false,
    envDir: false,
    logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [
      {
        name: "devices-browser-virtual-entry",
        enforce: "pre",
        resolveId(id) {
          if (id.replace(/\\/g, "/") === virtualEntry) return virtualEntry;
          return null;
        },
        load(id) {
          if (id.replace(/\\/g, "/") === virtualEntry) return entrySource;
          return null;
        },
      },
    ],
    build: {
      outDir: NodePath.join(tempBundleDir, "out"),
      emptyOutDir: true,
      sourcemap: false,
      minify: false,
      cssCodeSplit: false,
      lib: {
        entry: virtualEntry,
        formats: ["iife"],
        name: "DevicesBrowserHarness",
        fileName: () => "bundle.js",
      },
    },
  });
  const outDir = NodePath.join(tempBundleDir, "out");
  jsBundle = NodeFS.readFileSync(NodePath.join(outDir, "bundle.js"), "utf8");
  const cssFile = NodeFS.readdirSync(outDir).find((name) => name.endsWith(".css"));
  cssBundle = cssFile ? NodeFS.readFileSync(NodePath.join(outDir, cssFile), "utf8") : "";
} finally {
  NodeFS.rmSync(tempBundleDir, { recursive: true, force: true });
}

const db = new NodeSqlite.DatabaseSync(":memory:");
db.exec(
  "CREATE TABLE events(id INTEGER PRIMARY KEY,ticket TEXT,at TEXT,who TEXT,action TEXT,text TEXT)",
);
const write = createWriter(db, operations);
const session = {
  actor: "browser-fixture",
  authority: true,
  paired: true,
  grants: new Set(["devices/read", ...operations.map((op) => "devices/" + op.operation)]),
};
const backend = createFakeDeckBackend("online");

let simulateOutage = false;
let statusPaneRequests = 0;

async function handleTransport(method, path, body, headers) {
  if (simulateOutage) {
    return { __throw: true, reason: "offline" };
  }
  if (method === "GET" && path === "/api/deck/status?pane=1") {
    statusPaneRequests += 1;
  }
  const response = dispatchDeckRoutes(
    deckRoutes,
    { db, session, write, backend },
    { method, path, body, headers, allowedOrigin: "https://preview.invalid" },
  );
  if (method === "POST" && path === "/api/deck/control" && response.status === 200) {
    await processPendingDeviceRequests(db, write, session, backend);
    const refreshed = dispatchDeckRoutes(
      deckRoutes,
      { db, session, write, backend },
      { method: "GET", path: "/api/deck/status?pane=1", allowedOrigin: "https://preview.invalid" },
    );
    return {
      status: 200,
      contentType: "application/json",
      body: { ok: true, event: response.body.event, state: refreshed.body },
    };
  }
  if (response.contentType === "image/png" && response.body instanceof Uint8Array) {
    return {
      status: response.status,
      contentType: "image/png",
      body: Buffer.from(response.body).toString("base64"),
    };
  }
  return response;
}

const tempVideoDir = recordPath
  ? NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ge-10134-video-"))
  : null;

const browser = await chromium.launch({
  executablePath: process.env.BOARD_TEST_CHROMIUM || process.env.CHROMIUM_PATH,
  args: ["--autoplay-policy=no-user-gesture-required"],
});

async function pauseDemo(ms) {
  if (recordPath) await new Promise((resolve) => setTimeout(resolve, ms));
}

try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    ...(tempVideoDir
      ? { recordVideo: { dir: tempVideoDir, size: { width: 1280, height: 800 } } }
      : {}),
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);

  const errors = [];
  page.on("pageerror", (error) => errors.push("pageerror: " + error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push("console.error: " + msg.text());
  });

  // Check 17: abort any non-fixture origin request
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://preview.invalid") {
      errors.push("external request: " + url.href);
      return route.abort();
    }
    return route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><html><head><meta charset='utf-8'><title>Devices</title></head><body><main id='app'></main></body></html>",
    });
  });

  await page.exposeFunction("__deckTransport", handleTransport);
  await page.goto("https://preview.invalid/");
  await page.addStyleTag({
    content:
      "*{box-sizing:border-box}html,body{margin:0;padding:0;background:#090d16;color:#e9efff;font:16px system-ui}#app{padding:16px;max-width:100vw}" +
      cssBundle,
  });
  await page.addScriptTag({ content: jsBundle });

  const section = page.locator("section[data-sg-devices]");
  await section.waitFor();
  await pauseDemo(700);

  // Check 13 (connected mode): NO simulation button, header says DEVICES
  NodeAssert.equal(await page.getByRole("button", { name: "Start simulation" }).count(), 0);
  NodeAssert.equal(await section.getAttribute("data-mode"), "connected");
  NodeAssert.ok(await section.getByText("DEVICES", { exact: true }).isVisible());
  console.log("Check 13a (Connected mode shows DEVICES and no simulation button) PASS");

  // Check 15: Play & pause synthetic audio, switch across all 3 virtual outputs
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.getByRole("button", { name: "Pause", exact: true }).waitFor();
  NodeAssert.match(
    await page.locator("[data-sg-audio-status]").innerText(),
    /Playing · Deck speakers/,
  );
  await pauseDemo(700);

  await page.getByRole("button", { name: "Wired headphones", exact: true }).click();
  NodeAssert.equal(
    await page
      .getByRole("button", { name: "Wired headphones", exact: true })
      .getAttribute("aria-pressed"),
    "true",
  );
  NodeAssert.match(
    await page.locator("[data-sg-audio-status]").innerText(),
    /Playing · Wired headphones/,
  );
  await pauseDemo(700);

  await page.getByRole("button", { name: "Bluetooth headphones", exact: true }).click();
  NodeAssert.equal(
    await page
      .getByRole("button", { name: "Bluetooth headphones", exact: true })
      .getAttribute("aria-pressed"),
    "true",
  );
  NodeAssert.match(
    await page.locator("[data-sg-audio-status]").innerText(),
    /Playing · Bluetooth headphones/,
  );
  NodeAssert.ok(await page.locator("[data-sg-hint]").isVisible());
  await pauseDemo(800);

  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await page.getByRole("button", { name: "Play", exact: true }).waitFor();
  NodeAssert.match(
    await page.locator("[data-sg-audio-status]").innerText(),
    /Paused · Bluetooth headphones/,
  );
  console.log("Check 15 (Audio play/pause + Speakers/Wired/Bluetooth outputs) PASS");

  // Check 14 (controller navigation & Magnify + chat focus safety)
  let seq = 1;
  const sendPad = (action) =>
    page.evaluate(
      ({ nextAction, nextSeq }) => {
        window.postMessage(
          { source: "t3-shell", type: "sg-deck-action", action: nextAction, seq: nextSeq },
          location.origin,
        );
      },
      { nextAction: action, nextSeq: seq++ },
    );

  // Focus inside section and move across buttons
  await section.focus();
  await sendPad("subtab-next");
  const firstFocusText = await page.evaluate(() => document.activeElement?.textContent);
  NodeAssert.ok(firstFocusText && firstFocusText.trim().length > 0);
  await pauseDemo(500);
  await sendPad("hotkey:dd");
  const secondFocusText = await page.evaluate(() => document.activeElement?.textContent);
  NodeAssert.notEqual(secondFocusText, firstFocusText);
  await pauseDemo(500);
  await sendPad("hotkey:du");
  NodeAssert.equal(await page.evaluate(() => document.activeElement?.textContent), firstFocusText);
  // L1 toggles Magnify
  await sendPad("hotkey:l1");
  await page.waitForFunction(
    () => document.querySelector("section[data-sg-devices]")?.getAttribute("data-zoom") === "true",
  );
  await pauseDemo(700);
  await sendPad("hotkey:l1");
  await page.waitForFunction(
    () => document.querySelector("section[data-sg-devices]")?.getAttribute("data-zoom") === "false",
  );
  // Back returns focus to section
  await sendPad("back");
  NodeAssert.equal(
    await page.evaluate(() => document.activeElement?.hasAttribute("data-sg-devices")),
    true,
  );
  // Chat composer safety: never steal focus from chat textarea
  const chatInput = page.getByLabel("Chat composer");
  await chatInput.focus();
  await sendPad("subtab-next");
  await sendPad("hotkey:l1");
  await sendPad("back");
  NodeAssert.equal(await page.evaluate(() => document.activeElement?.id), "chat-composer");
  NodeAssert.equal(await section.getAttribute("data-zoom"), "false");

  // Dictate does NOT focus any input/textarea
  await page.getByRole("button", { name: "Dictate", exact: true }).click();
  await page.getByRole("button", { name: "Finish dictation", exact: true }).waitFor();
  NodeAssert.notEqual(await page.evaluate(() => document.activeElement?.tagName), "INPUT");
  NodeAssert.notEqual(await page.evaluate(() => document.activeElement?.tagName), "TEXTAREA");
  await page.getByRole("button", { name: "Finish dictation", exact: true }).click();
  await page.getByRole("button", { name: "Dictate", exact: true }).waitFor();
  console.log("Check 14a (Gamepad actions, Magnify, chat focus preservation, no input focus) PASS");

  // Check 12 UI side: Snapshot fetches real 1280x800 PNG via /api/deck/shot and displays <img>
  NodeAssert.equal(await page.locator("[data-sg-shot] img").count(), 0);
  await page.getByRole("button", { name: "Snapshot", exact: true }).click();
  const shotImg = page.locator("[data-sg-shot] img");
  await shotImg.waitFor();
  await page.waitForFunction(() => {
    const img = document.querySelector("[data-sg-shot] img");
    return Boolean(img && img.complete && img.naturalWidth === 1280 && img.naturalHeight === 800);
  });
  await pauseDemo(1000);
  console.log("Check 12 UI (Snapshot 1280x800 PNG fetched and rendered) PASS");

  // Check 7 UI side: Stale revision triggers exactly ONE automatic re-read of /api/deck/status?pane=1
  const outOfBandRev = dispatchDeckRoutes(
    deckRoutes,
    { db, session, write, backend },
    { method: "GET", path: "/api/deck/status", allowedOrigin: "https://preview.invalid" },
  ).body.revision;
  dispatchDeckRoutes(
    deckRoutes,
    { db, session, write, backend },
    {
      method: "POST",
      path: "/api/deck/control",
      body: { action: "drive-queue", revision: outOfBandRev, requestId: "oob-stale-trigger" },
      allowedOrigin: "https://preview.invalid",
    },
  );
  statusPaneRequests = 0;
  await page.getByRole("button", { name: "Find Deck", exact: true }).click();
  await page
    .locator("[data-sg-status]")
    .filter({ hasText: /Device state changed/ })
    .waitFor();
  NodeAssert.equal(statusPaneRequests, 1);
  // Next click succeeds cleanly with the refreshed revision!
  await page.getByRole("button", { name: "Find Deck", exact: true }).click();
  await page
    .locator("[data-sg-status]")
    .filter({ hasText: /Locator ping sent/ })
    .waitFor();
  console.log("Check 7 UI (Stale revision triggers single auto-refresh) PASS");

  // Check 9 UI side: Suspend pauses audio, locks wake-gated controls, Wake restores state & focus
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.getByRole("button", { name: "Pause", exact: true }).waitFor();
  await page.getByRole("button", { name: "Suspend", exact: true }).click();
  await page.getByRole("button", { name: "Wake", exact: true }).waitFor();
  NodeAssert.equal(
    await page.getByRole("button", { name: "Play", exact: true }).isDisabled(),
    true,
  );
  NodeAssert.equal(
    await page.getByRole("button", { name: "Film", exact: true }).isDisabled(),
    true,
  );
  NodeAssert.equal(
    await page.getByRole("button", { name: "Find Deck", exact: true }).isDisabled(),
    false,
  );
  NodeAssert.equal(
    await page.getByRole("button", { name: "Wake", exact: true }).isDisabled(),
    false,
  );
  NodeAssert.equal(
    await page.evaluate(() => {
      const area = document.querySelector("section[data-sg-devices]");
      return Boolean(area && area.contains(document.activeElement));
    }),
    true,
  );
  await pauseDemo(900);

  await page.getByRole("button", { name: "Wake", exact: true }).click();
  await page.getByRole("button", { name: "Suspend", exact: true }).waitFor();
  NodeAssert.equal(
    await page.getByRole("button", { name: "Film", exact: true }).isDisabled(),
    false,
  );
  NodeAssert.equal(
    await page.evaluate(() => {
      const area = document.querySelector("section[data-sg-devices]");
      const active = document.activeElement;
      return Boolean(
        area &&
        area.contains(active) &&
        active?.tagName !== "INPUT" &&
        active?.tagName !== "TEXTAREA",
      );
    }),
    true,
  );
  await pauseDemo(900);
  console.log("Check 9 UI (Suspend pauses audio + Wake restores state & focus) PASS");

  // Check 13b: Host outage shows "Device unavailable" and NEVER falls back to simulation
  simulateOutage = true;
  await page.getByRole("button", { name: "Check display", exact: true }).click();
  await page
    .getByRole("alert")
    .filter({ hasText: /Device unavailable/ })
    .waitFor();
  NodeAssert.equal(await page.getByRole("button", { name: "Start simulation" }).count(), 0);
  NodeAssert.equal(await section.getAttribute("data-mode"), "connected");
  await pauseDemo(700);
  simulateOutage = false;
  await page.getByRole("button", { name: "Check display", exact: true }).click();
  await page
    .locator("[data-sg-status]")
    .filter({ hasText: /display connected/ })
    .waitFor();
  NodeAssert.equal(await page.getByRole("alert").count(), 0);
  console.log("Check 13b (Host outage shows Device unavailable, zero fallback to simulation) PASS");

  // Check 14b: Layout & >=44px button targets at 1280x800, 1600x900, 1920x1080
  for (const [width, height] of [
    [1280, 800],
    [1600, 900],
    [1920, 1080],
  ]) {
    await page.setViewportSize({ width, height });
    await pauseDemo(width === 1600 ? 1100 : 300);
    const layout = await page.evaluate(() => {
      const buttons = [...document.querySelectorAll("section[data-sg-devices] button")].filter(
        (button) => button.getClientRects().length > 0,
      );
      const minHeight = Math.min(...buttons.map((button) => button.getBoundingClientRect().height));
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        buttonCount: buttons.length,
        minHeight,
      };
    });
    NodeAssert.ok(
      layout.scrollWidth <= layout.innerWidth,
      `Sideways overflow at ${width}x${height}: ${layout.scrollWidth} > ${layout.innerWidth}`,
    );
    NodeAssert.ok(
      layout.minHeight >= 44,
      `Button shorter than 44px at ${width}x${height}: ${layout.minHeight}`,
    );
  }
  console.log("Check 14b (1280x800, 1600x900, 1920x1080 zero overflow & >=44px targets) PASS");

  // Verify unconnected mode keeps honest labelled simulation
  const simPage = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  simPage.setDefaultTimeout(5000);
  await simPage.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://preview.invalid") return route.abort();
    return route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><html><head><meta charset='utf-8'></head><body><main id='app'></main></body></html>",
    });
  });
  await simPage.goto("https://preview.invalid/?mode=unconnected");
  await simPage.addStyleTag({ content: cssBundle });
  await simPage.addScriptTag({ content: jsBundle });
  await simPage.getByRole("button", { name: "Start simulation", exact: true }).click();
  await simPage.getByText("SIMULATION · VIRTUAL DEVICES", { exact: true }).waitFor();
  await simPage.getByRole("button", { name: "Exit simulation", exact: true }).click();
  await simPage.getByRole("button", { name: "Start simulation", exact: true }).waitFor();
  await simPage.close();
  console.log("Check 13c (Unconnected mode keeps labelled simulation) PASS");

  NodeAssert.deepEqual(errors, []);

  const videoHandle = recordPath ? page.video() : null;
  await context.close();

  if (recordPath && videoHandle) {
    const webmPath = await videoHandle.path();
    NodeFS.mkdirSync(NodePath.dirname(recordPath), { recursive: true });
    NodeChildProcess.execFileSync(
      "ffmpeg",
      [
        "-y",
        "-loglevel",
        "error",
        "-i",
        webmPath,
        "-vf",
        "scale=1280:800:flags=lanczos",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-crf",
        "20",
        "-movflags",
        "+faststart",
        recordPath,
      ],
      { stdio: "inherit" },
    );
    console.log("Recorded demo MP4:", recordPath);
  }
  console.log("ALL BROWSER FAKE-SERVICE CHECKS PASSED (Checks 7 UI, 9 UI, 12 UI, 13, 14, 15, 17)");
} finally {
  await browser.close();
  db.close();
  if (tempVideoDir) NodeFS.rmSync(tempVideoDir, { recursive: true, force: true });
}
