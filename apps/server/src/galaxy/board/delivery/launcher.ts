import { mkdirSync, writeFileSync, renameSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { inspect, payload } from "./operations.ts";
import type { BoardSession } from "../writer.ts";
import type { Target } from "../../../../../../packages/contracts/src/galaxy/board/delivery/index.ts";

// Both checks stage for next launch. They never replace a running process.
export function update(db: DatabaseSync, session: BoardSession, target: Target, profile: string) {
  const item = inspect(db, session, target).active;
  const dir = join(profile, target);
  mkdirSync(dir, { recursive: true });
  const pointer = join(dir, "current");
  const current = existsSync(pointer) ? Number(readFileSync(pointer, "utf8")) : 0;
  if (!Number.isSafeInteger(current) || current < 0) throw Error("Invalid installed version");
  if (item.serial <= current) return false;
  const data = payload(db, target, item);
  const file = join(dir, item.serial + (target === "linux-x64" ? ".AppImage" : ".zip"));
  const tmp = join(dir, randomUUID());
  writeFileSync(tmp, data, { flag: "wx", mode: 0o700 });
  renameSync(tmp, file);
  writeFileSync(tmp, String(item.serial), { flag: "wx" });
  renameSync(tmp, pointer);
  return true;
}
export const deckTimer = { startupMs: 120000, intervalMs: 900000 };
export function startDeckTimer(check: () => void, clock = globalThis) {
  let stopped = false;
  function tick() {
    try {
      check();
    } catch {
      /* Keep the installed version and retry at the next interval. */
    } finally {
      if (!stopped) timer = clock.setTimeout(tick, deckTimer.intervalMs);
    }
  }
  let timer = clock.setTimeout(tick, deckTimer.startupMs);
  return () => {
    stopped = true;
    clock.clearTimeout(timer);
  };
}

interface Workspace {
  home: string;
  jobs: readonly string[];
}
// Only attach to the existing authority. Repeated shortcut opens share the same wait.
export function tray(
  home: string,
  probe: (signal: AbortSignal) => Promise<Workspace | null>,
  wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
) {
  let opening: Promise<Workspace> | undefined;
  async function attach() {
    for (const timeout of [2000, 10000, 30000]) {
      const signal = AbortSignal.timeout(timeout);
      const workspace = await Promise.race([
        probe(signal),
        new Promise<null>((r) => signal.addEventListener("abort", () => r(null), { once: true })),
      ]).catch(() => null);
      if (workspace) {
        if (workspace.home !== home) throw Error("Different workspace");
        return workspace;
      }
      await wait(250);
    }
    throw Error("Still reconnecting. Retry without restarting jobs.");
  }
  return () =>
    (opening ??= attach().finally(() => {
      opening = undefined;
    }));
}
