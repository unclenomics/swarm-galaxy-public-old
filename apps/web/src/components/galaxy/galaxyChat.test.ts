import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { deriveThreadStatusKind, galaxyThreadKeyOf } from "./GalaxyThreadList";

function makeThread(overrides: {
  id: string;
  environmentId?: string;
  status?: EnvironmentThreadShell["source"]["status"];
  hasPendingApprovals?: boolean;
  hasPendingUserInput?: boolean;
  pendingRuntimeRequest?: EnvironmentThreadShell["source"]["pendingRuntimeRequest"];
}): EnvironmentThreadShell {
  return {
    id: overrides.id as ThreadId,
    environmentId: (overrides.environmentId ?? "env-1") as EnvironmentId,
    hasPendingApprovals: overrides.hasPendingApprovals ?? false,
    hasPendingUserInput: overrides.hasPendingUserInput ?? false,
    source: {
      status: overrides.status ?? "idle",
      pendingRuntimeRequest: overrides.pendingRuntimeRequest ?? null,
    },
  } as unknown as EnvironmentThreadShell;
}

describe("GalaxyThreadList helpers", () => {
  it("derives live status dot categories across all runtime and pending request states", () => {
    expect(deriveThreadStatusKind(makeThread({ id: "1", status: "preparing" }))).toBe("running");
    expect(deriveThreadStatusKind(makeThread({ id: "2", status: "queued" }))).toBe("running");
    expect(deriveThreadStatusKind(makeThread({ id: "3", status: "starting" }))).toBe("running");
    expect(deriveThreadStatusKind(makeThread({ id: "4", status: "running" }))).toBe("running");

    expect(deriveThreadStatusKind(makeThread({ id: "5", status: "waiting" }))).toBe("waiting");
    expect(
      deriveThreadStatusKind(makeThread({ id: "6", status: "running", hasPendingApprovals: true })),
    ).toBe("waiting");
    expect(
      deriveThreadStatusKind(makeThread({ id: "7", status: "running", hasPendingUserInput: true })),
    ).toBe("waiting");
    expect(
      deriveThreadStatusKind(
        makeThread({
          id: "8",
          status: "running",
          pendingRuntimeRequest: {
            id: "req-1",
            kind: "approval",
            createdAt: "2026-12-24T10:00:00.000Z",
          } as unknown as EnvironmentThreadShell["source"]["pendingRuntimeRequest"],
        }),
      ),
    ).toBe("waiting");

    expect(deriveThreadStatusKind(makeThread({ id: "9", status: "failed" as never }))).toBe(
      "error",
    );
    expect(deriveThreadStatusKind(makeThread({ id: "10", status: "error" as never }))).toBe(
      "error",
    );
    expect(deriveThreadStatusKind(makeThread({ id: "11", status: "idle" }))).toBe("idle");
    expect(deriveThreadStatusKind(makeThread({ id: "12", status: "completed" as never }))).toBe(
      "idle",
    );
  });

  it("names a chat by its computer and its own id", () => {
    const thread = makeThread({ id: "t-1", environmentId: "env-2" });
    expect(galaxyThreadKeyOf(thread)).toBe("env-2:t-1");
  });
});
