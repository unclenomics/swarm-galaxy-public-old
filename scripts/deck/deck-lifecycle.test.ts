// oxlint-disable effecttsgo/node-builtin-import -- Drives the real bash lifecycle scripts against a local HTTP fixture.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";

const DECK_SCRIPTS_DIR = NodePath.resolve(import.meta.dirname);
const IS_WINDOWS = HostProcess.Platform.defaultValue() === "win32";
const SHELL_SCRIPTS = [
  "ge_worker_launch.sh",
  "heartbeat.sh",
  "apply-steam-input.sh",
  "install-deck-ux.sh",
];

function findBash(): string | null {
  const candidates = IS_WINDOWS
    ? [
        "C:\\Program Files\\Git\\bin\\bash.exe",
        "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
        "bash",
      ]
    : ["bash"];
  for (const candidate of candidates) {
    try {
      NodeChildProcess.execFileSync(candidate, ["-c", "echo ok"], { stdio: "ignore" });
      return candidate;
    } catch {
      // try next
    }
  }
  return null;
}

const BASH = findBash();

async function startMockEnvironmentServer(envId: string) {
  let healthy = false;
  let healthyHits = 0;
  let onHealthyHit: (() => void) | null = null;
  const server = NodeHttp.createServer((req, res) => {
    if (req.url === "/.well-known/t3/environment" && healthy) {
      healthyHits++;
      onHealthyHit?.();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ environmentId: envId }));
      return;
    }
    res.writeHead(503);
    res.end("offline");
  });
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    port,
    url: `http://127.0.0.1:${port}/.well-known/t3/environment`,
    setHealthy: (next: boolean) => {
      healthy = next;
    },
    waitForHealthyHits: (targetHits: number) =>
      new Promise<void>((resolveHits) => {
        if (healthyHits >= targetHits) {
          resolveHits();
          return;
        }
        onHealthyHit = () => {
          if (healthyHits >= targetHits) {
            onHealthyHit = null;
            resolveHits();
          }
        };
      }),
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

function toPosixPath(p: string): string {
  if (!IS_WINDOWS) return p;
  const normalized = p.replace(/\\/g, "/");
  return normalized.replace(/^([A-Za-z]):/, (_, drive: string) => `/${drive.toLowerCase()}`);
}

function runBashAsync(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<{ readonly code: number | null; readonly stderr: string }> {
  return new Promise((resolveRun, rejectRun) => {
    const child = NodeChildProcess.spawn(BASH!, [...args], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", rejectRun);
    child.on("exit", (code) => resolveRun({ code, stderr }));
  });
}

describe.skipIf(!BASH)("Steam Deck lifecycle scripts", () => {
  it("passes bash -n syntax check on every script in scripts/deck", () => {
    for (const file of SHELL_SCRIPTS) {
      const fullPath = NodePath.join(DECK_SCRIPTS_DIR, file);
      expect(() =>
        NodeChildProcess.execFileSync(BASH!, ["-n", toPosixPath(fullPath)], { stdio: "pipe" }),
      ).not.toThrow();
    }
  });

  it("heartbeat.sh --once reports online then clean offline (at: 0, worker.online: false) and logs transitions", async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ge-deck-hb-"));
    const mock = await startMockEnvironmentServer("env-deck-test");
    try {
      const geHome = NodePath.join(dir, "ge-home");
      NodeFS.mkdirSync(geHome, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(geHome, "environment-id"), "env-deck-test\n");

      const hbFile = NodePath.join(dir, "ge-heartbeat.json");
      const hbLog = NodePath.join(dir, "ge-heartbeat.log");
      const script = toPosixPath(NodePath.join(DECK_SCRIPTS_DIR, "heartbeat.sh"));
      const env = {
        ...process.env,
        GE_HOME: toPosixPath(geHome),
        GE_PORT: String(mock.port),
        GE_ENDPOINT_URL: mock.url,
        GE_HEARTBEAT_FILE: toPosixPath(hbFile),
        GE_HEARTBEAT_LOG: toPosixPath(hbLog),
      };

      mock.setHealthy(true);
      const res1 = await runBashAsync([script, "--once"], env);
      expect(res1.code).toBe(0);
      const onlinePayload = JSON.parse(NodeFS.readFileSync(hbFile, "utf8")) as {
        at: number;
        last_online_at: number;
        worker: { online: boolean; environmentId: string; port: number };
      };
      expect(onlinePayload.at).toBeGreaterThan(0);
      expect(onlinePayload.last_online_at).toBe(onlinePayload.at);
      expect(onlinePayload.worker.online).toBe(true);
      expect(onlinePayload.worker.environmentId).toBe("env-deck-test");

      mock.setHealthy(false);
      const res2 = await runBashAsync([script, "--once"], env);
      expect(res2.code).toBe(0);
      const offlinePayload = JSON.parse(NodeFS.readFileSync(hbFile, "utf8")) as {
        at: number;
        last_online_at: number;
        worker: { online: boolean; environmentId: string; port: number };
      };
      expect(offlinePayload.at).toBe(0);
      expect(offlinePayload.last_online_at).toBe(onlinePayload.at);
      expect(offlinePayload.worker.online).toBe(false);

      const logText = NodeFS.readFileSync(hbLog, "utf8");
      expect(logText).toContain("offline -> online");
      expect(logText).toContain("online -> offline");
    } finally {
      await mock.close();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ge_worker_launch.sh launches Steam tile in Game Mode and exits 0 cleanly when user closes the app", async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ge-deck-gm-"));
    const mock = await startMockEnvironmentServer("env-gm-test");
    try {
      const geHome = NodePath.join(dir, "ge-home");
      NodeFS.mkdirSync(geHome, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(geHome, "environment-id"), "env-gm-test\n");
      const steamPidFile = NodePath.join(dir, "steam.pid");
      const steamPipe = NodePath.join(dir, "steam.pipe");
      const steamArgsLog = NodePath.join(dir, "steam-args.log");
      const fakeSteam = NodePath.join(dir, "fake-steam.sh");
      // Spawn a real bash sleep process so `kill -0 $(cat steam.pid)` works inside MSYS2/Git Bash too.
      const dummySteamProc = NodeChildProcess.spawn(
        BASH!,
        ["-c", `echo $$ > "${toPosixPath(steamPidFile)}"; exec sleep 30`],
        { stdio: "ignore" },
      );
      NodeFS.writeFileSync(steamPipe, "");
      NodeFS.writeFileSync(
        fakeSteam,
        `#!/usr/bin/env bash\necho "$@" > "${toPosixPath(steamArgsLog)}"\n`,
        { mode: 0o755 },
      );
      if (!IS_WINDOWS) NodeFS.chmodSync(fakeSteam, 0o755);

      await vi.waitFor(() => {
        expect(NodeFS.existsSync(steamPidFile)).toBe(true);
        expect(NodeFS.readFileSync(steamPidFile, "utf8").trim().length).toBeGreaterThan(0);
      });

      const script = toPosixPath(NodePath.join(DECK_SCRIPTS_DIR, "ge_worker_launch.sh"));
      try {
        const child = NodeChildProcess.spawn(BASH!, [script], {
          env: {
            ...process.env,
            GE_FORCE_MODE: "gamemode",
            GE_HOME: toPosixPath(geHome),
            GE_PORT: String(mock.port),
            GE_ENDPOINT_URL: mock.url,
            GE_GAME_ID: "3687743182",
            GE_STEAM_BIN: toPosixPath(fakeSteam),
            GE_STEAM_PID_FILE: toPosixPath(steamPidFile),
            GE_STEAM_PIPE: toPosixPath(steamPipe),
            GE_LOG_FILE: toPosixPath(NodePath.join(dir, "launch.log")),
            GE_PROBE_INTERVAL_SECS: "1",
            GE_STARTUP_TIMEOUT_SECS: "15",
          },
          stdio: "pipe",
        });

        await vi.waitFor(() => {
          expect(NodeFS.existsSync(steamArgsLog)).toBe(true);
        });
        mock.setHealthy(true);
        await mock.waitForHealthyHits(1);
        mock.setHealthy(false);

        const exitCode = await new Promise<number | null>((resolveExit) => {
          child.on("exit", (code) => resolveExit(code));
        });
        expect(exitCode).toBe(0);
        expect(NodeFS.readFileSync(steamArgsLog, "utf8").trim()).toBe(
          "steam://rungameid/3687743182",
        );
      } finally {
        dummySteamProc.kill();
      }
    } finally {
      await mock.close();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ge_worker_launch.sh falls back to direct AppImage in Desktop Mode and exits 0 on SIGTERM", async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ge-deck-dm-"));
    const mock = await startMockEnvironmentServer("env-dm-test");
    try {
      const geHome = NodePath.join(dir, "ge-home");
      NodeFS.mkdirSync(geHome, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(geHome, "environment-id"), "env-dm-test\n");
      const appImageLog = NodePath.join(dir, "appimage.log");
      const fakeAppImage = NodePath.join(dir, "SwarmGalaxy.AppImage");
      NodeFS.writeFileSync(
        fakeAppImage,
        `#!/usr/bin/env bash\necho "HOME=$T3CODE_HOME PORT=$T3CODE_PORT ARGS=$*" > "${toPosixPath(appImageLog)}"\n`,
        { mode: 0o755 },
      );
      if (!IS_WINDOWS) NodeFS.chmodSync(fakeAppImage, 0o755);

      const script = toPosixPath(NodePath.join(DECK_SCRIPTS_DIR, "ge_worker_launch.sh"));
      const child = NodeChildProcess.spawn(BASH!, [script], {
        env: {
          ...process.env,
          GE_FORCE_MODE: "desktop",
          GE_HOME: toPosixPath(geHome),
          GE_PORT: String(mock.port),
          GE_ENDPOINT_URL: mock.url,
          GE_APPIMAGE: toPosixPath(fakeAppImage),
          GE_STEAM_PID_FILE: toPosixPath(NodePath.join(dir, "missing.pid")),
          GE_STEAM_PIPE: toPosixPath(NodePath.join(dir, "missing.pipe")),
          GE_LOG_FILE: toPosixPath(NodePath.join(dir, "launch.log")),
          GE_DESKTOP_DIRECT_FALLBACK_SECS: "1",
          GE_PROBE_INTERVAL_SECS: "1",
          GE_STARTUP_TIMEOUT_SECS: "15",
        },
        stdio: "pipe",
      });

      await vi.waitFor(
        () => {
          expect(NodeFS.existsSync(appImageLog)).toBe(true);
        },
        { timeout: 5000 },
      );
      mock.setHealthy(true);
      await mock.waitForHealthyHits(1);

      const appLog = NodeFS.readFileSync(appImageLog, "utf8").trim();
      expect(appLog).toContain(`PORT=${mock.port}`);
      expect(appLog).toContain("ARGS=--no-sandbox");

      if (IS_WINDOWS) {
        mock.setHealthy(false);
      } else {
        child.kill("SIGTERM");
      }
      const exitCode = await new Promise<number | null>((resolveExit) => {
        child.on("exit", (code) => resolveExit(code));
      });
      expect(exitCode).toBe(0);
    } finally {
      await mock.close();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
});
