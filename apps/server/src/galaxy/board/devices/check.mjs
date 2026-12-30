import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";
import { deferredLegacyControls } from "../../../../../../packages/contracts/src/galaxy/board/devices/index.ts";
import { createWriter } from "../writer.ts";
import { createFakeDeckBackend } from "./fakeBackend.ts";
import operations, {
  processPendingDeviceRequests,
  readDeviceRequests,
  readDevices,
} from "./operations.ts";
import deckRoutes, { deckRequest, validateDeckRoutes } from "./routes.ts";

// Check 17 guard: fail immediately if anything tries to make an outbound fetch.
let outboundFetchCalls = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => {
  outboundFetchCalls += 1;
  throw new Error("Unexpected outbound fetch in offline fake-service check");
};

function setupDb(filePath = ":memory:") {
  const db = new NodeSqlite.DatabaseSync(filePath);
  db.exec(
    "CREATE TABLE events(id INTEGER PRIMARY KEY,ticket TEXT,at TEXT,who TEXT,action TEXT,text TEXT)",
  );
  return db;
}

const fullGrants = new Set(["devices/read", ...operations.map((op) => "devices/" + op.operation)]);

function makeSession(overrides = {}) {
  return {
    actor: "fixture-alice",
    authority: true,
    paired: true,
    grants: fullGrants,
    ...overrides,
  };
}

function parsePngDimensions(bytes) {
  NodeAssert.ok(bytes instanceof Uint8Array, "Expected Uint8Array PNG payload");
  NodeAssert.ok(bytes.length > 33, "PNG payload too short");
  const expectedMagic = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < expectedMagic.length; i++) {
    NodeAssert.equal(bytes[i], expectedMagic[i], "Invalid PNG magic byte at " + i);
  }
  const chunkType = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  NodeAssert.equal(chunkType, "IHDR");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
}

async function createHostWriter(db) {
  if (process.argv[2]) {
    const compiled = await import(NodeURL.pathToFileURL(NodePath.resolve(process.argv[2])).href);
    return compiled.createBoardHost(db);
  }
  return createWriter(db, operations);
}

try {
  const db = setupDb();
  const write = await createHostWriter(db);
  const backend = createFakeDeckBackend("online");
  const session = makeSession();
  const req = (method, path, body, options = {}) =>
    deckRequest(db, options.session ?? session, write, method, path, body, {
      backend: "backend" in options ? options.backend : backend,
      headers: options.headers,
      allowedOrigin: options.allowedOrigin,
    });

  // Check 1: Registration (5 routes, duplicate rejected, bad method rejected, unlisted 404, wrong method 405)
  NodeAssert.equal(deckRoutes.length, 5);
  NodeAssert.deepEqual(
    deckRoutes.map((r) => r.method + " " + r.path),
    [
      "GET /api/deck/status",
      "GET /api/deck/drive",
      "GET /api/deck/pull",
      "GET /api/deck/shot",
      "POST /api/deck/control",
    ],
  );
  NodeAssert.throws(
    () => validateDeckRoutes([...deckRoutes, deckRoutes[0]]),
    /Duplicate Deck route path/,
  );
  NodeAssert.throws(
    () =>
      validateDeckRoutes([
        {
          method: /** @type {any} */ ("DELETE"),
          path: "/api/deck/status",
          handle: deckRoutes[0].handle,
        },
      ]),
    /Unsupported Deck route method/,
  );
  NodeAssert.equal(req("GET", "/api/deck/unlisted").status, 404);
  NodeAssert.equal(req("POST", "/api/deck/status").status, 405);
  NodeAssert.equal(req("GET", "/api/deck/control").status, 405);
  console.log("Check 1 (Registration, 404 unlisted, 405 wrong method, duplicate rejection) PASS");

  // Check 2: Sign-in enforced strictly from BoardSession (ignores spoofed body/query/headers)
  const spoofHeaders = {
    "x-board-authority": "true",
    "x-board-paired": "true",
    "x-board-actor": "spoofed-admin",
    "x-board-grants": "devices/read,devices/find",
  };
  for (const badSession of [
    makeSession({ paired: false }),
    makeSession({ authority: false }),
    makeSession({ actor: "" }),
    makeSession({ actor: "   " }),
  ]) {
    NodeAssert.equal(
      req("GET", "/api/deck/status?authority=1&paired=1&actor=admin", undefined, {
        session: badSession,
        headers: spoofHeaders,
      }).status,
      403,
    );
    NodeAssert.equal(
      req(
        "POST",
        "/api/deck/control?authority=1&paired=1&actor=admin",
        {
          action: "find",
          revision: 0,
          requestId: "spoof-1",
          authority: true,
          paired: true,
          actor: "admin",
          grants: ["devices/find"],
        },
        { session: badSession, headers: spoofHeaders },
      ).status,
      403,
    );
  }
  console.log("Check 2 (Sign-in & spoofed session fields refused) PASS");

  // Check 3: Grants (missing devices/read refuses all 4 GETs; missing devices/film refuses film while find works)
  const noReadSession = makeSession({
    grants: new Set(operations.map((op) => "devices/" + op.operation)),
  });
  for (const getPath of [
    "/api/deck/status",
    "/api/deck/drive",
    "/api/deck/pull",
    "/api/deck/shot",
  ]) {
    NodeAssert.equal(req("GET", getPath, undefined, { session: noReadSession }).status, 403);
  }
  const noFilmGrants = new Set(fullGrants);
  noFilmGrants.delete("devices/film");
  const noFilmSession = makeSession({ grants: noFilmGrants });
  NodeAssert.equal(
    req(
      "POST",
      "/api/deck/control",
      { action: "film", revision: 0, requestId: "no-film-1" },
      { session: noFilmSession },
    ).status,
    403,
  );
  const findAllowed = req(
    "POST",
    "/api/deck/control",
    { action: "find", revision: 0, requestId: "find-allowed-1" },
    { session: noFilmSession },
  );
  NodeAssert.equal(findAllowed.status, 200);
  await processPendingDeviceRequests(db, write, session, backend);
  console.log("Check 3 (Per-operation and read grants) PASS");

  // Check 4: Reads never act (all 4 GETs leave DB, events, requests, and backend call log unchanged)
  const snapshotBeforeReads = () => ({
    events: Number(db.prepare("SELECT COUNT(*) AS c FROM events").get().c),
    requests: readDeviceRequests(db, session.actor).length,
    state: JSON.stringify(readDevices(db, session.actor)),
    calls: backend.calls().length,
  });
  const beforeReads1 = snapshotBeforeReads();
  NodeAssert.equal(req("GET", "/api/deck/status").status, 200);
  NodeAssert.equal(req("GET", "/api/deck/status?pane=1").status, 200);
  NodeAssert.equal(req("GET", "/api/deck/drive").status, 200);
  NodeAssert.equal(req("GET", "/api/deck/pull").status, 404);
  NodeAssert.equal(req("GET", "/api/deck/shot").status, 404);
  NodeAssert.deepEqual(snapshotBeforeReads(), beforeReads1);
  console.log("Check 4 (All 4 GET routes strictly read-only) PASS");

  // Check 5: Cross-origin POST refused with 403; same-origin POST allowed
  const curRev = req("GET", "/api/deck/status").body.revision;
  NodeAssert.equal(
    req(
      "POST",
      "/api/deck/control",
      { action: "find", revision: curRev, requestId: "cors-bad-1" },
      { headers: { Origin: "https://evil.example" }, allowedOrigin: "https://fixture.invalid" },
    ).status,
    403,
  );
  NodeAssert.equal(
    req(
      "POST",
      "/api/deck/control",
      { action: "find", revision: curRev, requestId: "cors-good-1" },
      { headers: { Origin: "https://fixture.invalid" }, allowedOrigin: "https://fixture.invalid" },
    ).status,
    200,
  );
  await processPendingDeviceRequests(db, write, session, backend);
  console.log("Check 5 (Cross-origin POST refused 403) PASS");

  // Check 6: Repeats (idempotent requestId vs 409 conflict on different input)
  const revForRepeat = req("GET", "/api/deck/status").body.revision;
  const firstQueue = req("POST", "/api/deck/control", {
    action: "drive-queue",
    revision: revForRepeat,
    requestId: "repeat-drive-1",
  });
  const secondQueue = req("POST", "/api/deck/control", {
    action: "drive-queue",
    revision: revForRepeat,
    requestId: "repeat-drive-1",
  });
  NodeAssert.equal(firstQueue.status, 200);
  NodeAssert.equal(secondQueue.status, 200);
  NodeAssert.equal(firstQueue.body.event, secondQueue.body.event);
  NodeAssert.equal(req("GET", "/api/deck/drive").body.queued, 1);
  const conflictQueue = req("POST", "/api/deck/control", {
    action: "drive-queue",
    revision: revForRepeat + 1,
    requestId: "repeat-drive-1",
  });
  NodeAssert.equal(conflictQueue.status, 409);
  await processPendingDeviceRequests(db, write, session, backend);
  console.log("Check 6 (Idempotent repeat & 409 conflict) PASS");

  // Check 7: Stale screen (old revision returns 409 "Device state changed")
  const staleRes = req("POST", "/api/deck/control", {
    action: "film",
    revision: 0,
    requestId: "stale-rev-1",
  });
  NodeAssert.equal(staleRes.status, 409);
  NodeAssert.match(String(staleRes.body.error), /Device state changed/);
  console.log("Check 7 (Stale revision 409) PASS");

  // Check 12: Screenshot (404 before capture; 200 image/png 1280x800 after shot + worker)
  NodeAssert.equal(req("GET", "/api/deck/shot").status, 404);
  const revForShot = req("GET", "/api/deck/status").body.revision;
  const shotPost = req("POST", "/api/deck/control", {
    action: "shot",
    revision: revForShot,
    requestId: "shot-1",
  });
  NodeAssert.equal(shotPost.status, 200);
  // Before worker finishes, fake backend has not stored PNG yet -> 404 honestly!
  NodeAssert.equal(req("GET", "/api/deck/shot").status, 404);
  await processPendingDeviceRequests(db, write, session, backend);
  const shotCapture = req("GET", "/api/deck/status?pane=1").body.capture;
  NodeAssert.ok(typeof shotCapture === "number");
  const beforeReads2 = snapshotBeforeReads();
  const shotImg = req("GET", "/api/deck/shot?at=" + shotCapture);
  NodeAssert.equal(shotImg.status, 200);
  NodeAssert.equal(shotImg.contentType, "image/png");
  NodeAssert.deepEqual(parsePngDimensions(shotImg.body), { width: 1280, height: 800 });
  const shotImgDefault = req("GET", "/api/deck/shot");
  NodeAssert.equal(shotImgDefault.status, 200);
  NodeAssert.equal(shotImgDefault.contentType, "image/png");
  NodeAssert.equal(req("GET", "/api/deck/shot?at=1").status, 404);
  const pullRead = req("GET", "/api/deck/pull");
  NodeAssert.equal(pullRead.status, 200);
  NodeAssert.equal(pullRead.body.at, shotCapture);
  // Re-verify Check 4 after snapshot exists: GET /shot and GET /pull never mutate anything!
  NodeAssert.deepEqual(snapshotBeforeReads(), beforeReads2);
  console.log("Check 12 (Screenshot 404 -> 200 1280x800 PNG + read-only verify) PASS");

  // Check 8: Two people (actor isolation)
  const bobSession = makeSession({ actor: "fixture-bob" });
  NodeAssert.equal(readDevices(db, "fixture-bob").revision, 0);
  NodeAssert.equal(
    req("GET", "/api/deck/status", undefined, { session: bobSession }).body.revision,
    0,
  );
  NodeAssert.equal(req("GET", "/api/deck/shot", undefined, { session: bobSession }).status, 404);
  const bobDock = req(
    "POST",
    "/api/deck/control",
    { action: "dock", revision: 0, requestId: "bob-dock-1" },
    { session: bobSession },
  );
  NodeAssert.equal(bobDock.status, 200);
  NodeAssert.equal(readDevices(db, "fixture-bob").docked, true);
  NodeAssert.equal(readDevices(db, "fixture-alice").docked, false);
  console.log("Check 8 (Actor isolation) PASS");

  // Check 9: Suspend and return
  for (const action of ["film", "dictation", "phone", "dock", "mascot", "qa", "pull"]) {
    const rev = req("GET", "/api/deck/status").body.revision;
    const res = req("POST", "/api/deck/control", {
      action,
      revision: rev,
      requestId: "lifecycle-" + action,
    });
    NodeAssert.equal(res.status, 200, "Failed action " + action);
    await processPendingDeviceRequests(db, write, session, backend);
  }
  const revBeforeSuspend = req("GET", "/api/deck/status").body.revision;
  NodeAssert.equal(
    req("POST", "/api/deck/control", {
      action: "suspend",
      revision: revBeforeSuspend,
      requestId: "suspend-1",
    }).status,
    200,
  );
  const suspendedRev = req("GET", "/api/deck/status").body.revision;
  for (const blocked of ["film", "qa", "shot", "dock", "minimize", "dictation", "drive-queue"]) {
    const blockedRes = req("POST", "/api/deck/control", {
      action: blocked,
      revision: suspendedRev,
      requestId: "blocked-" + blocked,
    });
    NodeAssert.equal(blockedRes.status, 400);
    NodeAssert.match(String(blockedRes.body.error), /Wake the Deck first/);
  }
  NodeAssert.equal(
    req("POST", "/api/deck/control", {
      action: "find",
      revision: suspendedRev,
      requestId: "find-while-suspended",
    }).status,
    200,
  );
  const wakeRev = req("GET", "/api/deck/status").body.revision;
  NodeAssert.equal(
    req("POST", "/api/deck/control", {
      action: "wake",
      revision: wakeRev,
      requestId: "wake-1",
    }).status,
    200,
  );
  await processPendingDeviceRequests(db, write, session, backend);
  const afterWake = req("GET", "/api/deck/status?pane=1").body;
  NodeAssert.equal(afterWake.suspended, false);
  NodeAssert.equal(afterWake.online, true);
  NodeAssert.equal(afterWake.filming, false);
  NodeAssert.equal(afterWake.dictating, false);
  NodeAssert.equal(afterWake.phone, true);
  NodeAssert.equal(afterWake.docked, true);
  console.log("Check 9 (Suspend locks wake-gated actions; find + wake restore) PASS");

  // Check 10: Offline Deck (offline, wakes-mid-job, heartbeat-fails)
  {
    const offDb = setupDb();
    const offWrite = await createHostWriter(offDb);
    const offSession = makeSession({ actor: "offline-tester" });
    const offBackend = createFakeDeckBackend("offline");

    const shotOff = deckRequest(
      offDb,
      offSession,
      offWrite,
      "POST",
      "/api/deck/control",
      { action: "shot", revision: 0, requestId: "off-shot-1" },
      { backend: offBackend },
    );
    NodeAssert.equal(shotOff.status, 200);
    await processPendingDeviceRequests(offDb, offWrite, offSession, offBackend);
    const afterOffShot = deckRequest(
      offDb,
      offSession,
      offWrite,
      "GET",
      "/api/deck/status?pane=1",
      undefined,
      { backend: offBackend },
    ).body;
    NodeAssert.equal(afterOffShot.online, false);
    NodeAssert.equal(afterOffShot.capture, null);
    NodeAssert.match(afterOffShot.message, /offline/i);
    NodeAssert.equal(
      deckRequest(offDb, offSession, offWrite, "GET", "/api/deck/shot", undefined, {
        backend: offBackend,
      }).status,
      404,
    );

    const filmOff = deckRequest(
      offDb,
      offSession,
      offWrite,
      "POST",
      "/api/deck/control",
      { action: "film", revision: afterOffShot.revision, requestId: "off-film-1" },
      { backend: offBackend },
    );
    NodeAssert.equal(filmOff.status, 200);
    await processPendingDeviceRequests(offDb, offWrite, offSession, offBackend);
    const afterOffFilm = readDevices(offDb, offSession.actor);
    NodeAssert.match(afterOffFilm.message, /starts when the Deck wakes/);
    NodeAssert.ok(afterOffFilm.queuedJobs.includes("film"));

    const qaOff = deckRequest(
      offDb,
      offSession,
      offWrite,
      "POST",
      "/api/deck/control",
      { action: "qa", revision: afterOffFilm.revision, requestId: "off-qa-1" },
      { backend: offBackend },
    );
    NodeAssert.equal(qaOff.status, 200);
    await processPendingDeviceRequests(offDb, offWrite, offSession, offBackend);
    const afterOffQa = readDevices(offDb, offSession.actor);
    NodeAssert.match(afterOffQa.message, /starts when the Deck wakes/);
    NodeAssert.ok(afterOffQa.queuedJobs.includes("qa"));

    // wakes-mid-job: bring Deck online and drain queued jobs
    const wakeMidBackend = createFakeDeckBackend("wakes-mid-job");
    wakeMidBackend.setOnline(true);
    const drained = await processPendingDeviceRequests(
      offDb,
      offWrite,
      offSession,
      wakeMidBackend,
      {
        drainQueued: true,
      },
    );
    NodeAssert.ok(drained >= 2);
    const afterDrain = readDevices(offDb, offSession.actor);
    NodeAssert.equal(afterDrain.online, true);
    NodeAssert.deepEqual(afterDrain.queuedJobs, []);

    // heartbeat-fails: wake fails cleanly with online: false
    const hbBackend = createFakeDeckBackend("heartbeat-fails");
    const hbWake = deckRequest(
      offDb,
      offSession,
      offWrite,
      "POST",
      "/api/deck/control",
      { action: "wake", revision: afterDrain.revision, requestId: "hb-wake-1" },
      { backend: hbBackend },
    );
    NodeAssert.equal(hbWake.status, 200);
    await processPendingDeviceRequests(offDb, offWrite, offSession, hbBackend);
    const afterHb = readDevices(offDb, offSession.actor);
    NodeAssert.equal(afterHb.online, false);
    NodeAssert.match(afterHb.message, /heartbeat failed/i);
    offDb.close();
  }
  console.log("Check 10 (Offline Deck, queued film/qa, wakes-mid-job, heartbeat-fails) PASS");

  // Check 11: Slow Deck does NOT hold SQLite write lock + supports timeout cleanly
  {
    const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "deck-slow-"));
    const dbPath = NodePath.join(tempDir, "devices.sqlite");
    const slowDb = setupDb(dbPath);
    const concurrentDb = new NodeSqlite.DatabaseSync(dbPath);
    try {
      const slowWrite = await createHostWriter(slowDb);
      const slowSession = makeSession({ actor: "slow-tester" });
      const slowBackend = createFakeDeckBackend("slow", { delayMs: 220 });

      const t0 = Date.now();
      const postRes = deckRequest(
        slowDb,
        slowSession,
        slowWrite,
        "POST",
        "/api/deck/control",
        { action: "qa", revision: 0, requestId: "slow-qa-1" },
        { backend: slowBackend },
      );
      const postElapsed = Date.now() - t0;
      NodeAssert.equal(postRes.status, 200);
      NodeAssert.ok(postElapsed < 150, "POST control should not block on slow backend");

      const workerPromise = processPendingDeviceRequests(
        slowDb,
        slowWrite,
        slowSession,
        slowBackend,
        { timeoutMs: 1500 },
      );
      // Concurrent external SQLite write + concurrent board write while backend call is in flight
      concurrentDb.exec("BEGIN IMMEDIATE");
      concurrentDb
        .prepare("INSERT INTO events(ticket,at,who,action,text) VALUES (?,?,?,?,?)")
        .run("devices", new Date().toISOString(), "cli-concurrent", "cli/check", "non-blocking");
      concurrentDb.exec("COMMIT");

      const concurrentControl = deckRequest(
        slowDb,
        slowSession,
        slowWrite,
        "POST",
        "/api/deck/control",
        { action: "find", revision: 1, requestId: "slow-concurrent-find" },
        { backend: slowBackend },
      );
      NodeAssert.equal(concurrentControl.status, 200);
      await workerPromise;

      // Also verify timeout handling cleanly records timeout without holding locks
      const timeoutBackend = createFakeDeckBackend("slow", { delayMs: 250 });
      const revBeforeTimeout = readDevices(slowDb, slowSession.actor).revision;
      deckRequest(
        slowDb,
        slowSession,
        slowWrite,
        "POST",
        "/api/deck/control",
        { action: "qa", revision: revBeforeTimeout, requestId: "slow-timeout-1" },
        { backend: timeoutBackend },
      );
      await processPendingDeviceRequests(slowDb, slowWrite, slowSession, timeoutBackend, {
        timeoutMs: 35,
      });
      const timeoutRequests = readDeviceRequests(slowDb, slowSession.actor);
      NodeAssert.ok(timeoutRequests.some((r) => r.status === "timeout"));
      NodeAssert.match(readDevices(slowDb, slowSession.actor).message, /timed out/i);
    } finally {
      concurrentDb.close();
      slowDb.close();
      NodeFS.rmSync(tempDir, { recursive: true, force: true });
    }
  }
  console.log("Check 11 (Slow Deck non-blocking concurrent SQLite write + timeout) PASS");

  // Check 16: Old-shape replay & explicit deferred legacy actions
  {
    const statusShort = req("GET", "/api/deck/status").body;
    for (const key of ["ok", "online", "suspended", "revision", "minimize", "shot"]) {
      NodeAssert.ok(key in statusShort, "Missing status key: " + key);
    }
    const statusPane = req("GET", "/api/deck/status?pane=1").body;
    for (const key of [
      "ok",
      "online",
      "suspended",
      "revision",
      "docked",
      "minimized",
      "dictating",
      "mascot",
      "phone",
      "filming",
      "activeJob",
      "queue",
      "queuedJobs",
      "capture",
      "lastPullAt",
      "shot",
      "message",
    ]) {
      NodeAssert.ok(key in statusPane, "Missing status?pane=1 key: " + key);
    }
    const driveShape = req("GET", "/api/deck/drive").body;
    for (const key of ["ok", "state", "pending", "queued", "message"]) {
      NodeAssert.ok(key in driveShape, "Missing drive key: " + key);
    }
    const pullShape = req("GET", "/api/deck/pull").body;
    for (const key of ["ok", "available", "at", "lastPullAt", "width", "height", "url"]) {
      NodeAssert.ok(key in pullShape, "Missing pull key: " + key);
    }
    NodeAssert.deepEqual(
      [...deferredLegacyControls],
      ["drive-input", "linux-build", "sv2d-server", "sv2d-login"],
    );
    const rev = req("GET", "/api/deck/status").body.revision;
    for (const deferred of deferredLegacyControls) {
      const res = req("POST", "/api/deck/control", {
        action: deferred,
        revision: rev,
        requestId: "deferred-" + deferred,
      });
      NodeAssert.equal(res.status, 400);
      NodeAssert.match(String(res.body.error), /Unknown device control/);
    }
  }
  console.log("Check 16 (Old-shape 5-route comparison & deferred legacy actions gated) PASS");

  // Check 17: Nothing leaves (zero outbound fetch, zero child_process / ssh / non-fixture sockets in devices code)
  NodeAssert.equal(outboundFetchCalls, 0);
  const devicesFiles = [
    NodePath.resolve(import.meta.dirname, "fakeBackend.ts"),
    NodePath.resolve(import.meta.dirname, "operations.ts"),
    NodePath.resolve(import.meta.dirname, "routes.ts"),
    NodePath.resolve(
      import.meta.dirname,
      "../../../../../../packages/contracts/src/galaxy/board/devices/index.ts",
    ),
    NodePath.resolve(
      import.meta.dirname,
      "../../../../../web/src/components/galaxy/board/devices/connect.tsx",
    ),
    NodePath.resolve(
      import.meta.dirname,
      "../../../../../web/src/components/galaxy/board/devices/panel.tsx",
    ),
    NodePath.resolve(
      import.meta.dirname,
      "../../../../../web/src/components/galaxy/board/devices/music.ts",
    ),
  ];
  for (const filePath of devicesFiles) {
    const src = NodeFS.readFileSync(filePath, "utf8");
    NodeAssert.doesNotMatch(
      src,
      /node:child_process|node:net|node:dgram|node:tls|\bspawn\s*\(|\bexecFile/,
    );
    NodeAssert.doesNotMatch(src, /https?:\/\/(?!fixture\.invalid|www\.w3\.org)/i);
  }
  console.log("Check 17 (Zero outbound requests, sockets, or child processes) PASS");

  db.close();
  console.log(
    "ALL SERVER FAKE-SERVICE CHECKS PASSED (Checks 1-12, 16, 17" +
      (process.argv[2] ? ", compiled host bundle" : "") +
      ")",
  );
} finally {
  globalThis.fetch = originalFetch;
}
