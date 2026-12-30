import { describe, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import {
  EMPTY_PROVIDERS_SNAPSHOT,
  findSecretViolation,
  readGalaxyProvidersSnapshot,
  sanitizeGalaxyProvidersSnapshot,
  signProviderInstruction,
  verifySignedProviderInstruction,
  writeGalaxyProvidersSnapshot,
} from "./GalaxyProviders.ts";

describe("GalaxyProviders", () => {
  it("rejects secret-like keys and values", () => {
    expect(findSecretViolation({ api_key: "123" })).not.toBeNull();
    expect(findSecretViolation({ token: "abc" })).not.toBeNull();
    expect(findSecretViolation({ detail: "sk-1234567890abcdef123456" })).not.toBeNull();
    expect(findSecretViolation({ detail: "AKIA1234567890ABCDEF" })).not.toBeNull();
    expect(
      findSecretViolation({
        revision: 1,
        updatedAt: 1700000000,
        providers: [
          {
            id: "practice",
            name: "Practice provider",
            category: "practice",
            icon: "practice",
            summary: "Safe test provider",
            status: "connected",
            statusLabel: "Connected",
            detail: "",
            connectedAt: 1700000000,
            updatedAt: 1700000000,
          },
        ],
      }),
    ).toBeNull();
  });

  it("verifies signed provider_update instructions and rejects wrong owner or signature", () => {
    const signingKey = "test-signing-key-0123456789abcdef";
    const owner = "a".repeat(24);
    const payload = {
      revision: 2,
      updatedAt: 1700000002,
      providers: [
        {
          id: "practice",
          name: "Practice provider",
          category: "practice",
          icon: "practice",
          summary: "Built-in practice provider.",
          status: "connected" as const,
          statusLabel: "Connected",
          detail: "Synced",
          connectedAt: 1700000002,
          updatedAt: 1700000002,
        },
      ],
    };
    const base = {
      owner,
      change_id: "prv-12345678",
      kind: "provider_update" as const,
      payload,
      created_at: 1700000002,
    };
    const signature = signProviderInstruction(signingKey, base);
    const signed = { ...base, signature };

    expect(verifySignedProviderInstruction(signingKey, signed, owner).ok).toBe(true);
    expect(verifySignedProviderInstruction(signingKey, signed, "b".repeat(24)).ok).toBe(false);
    expect(
      verifySignedProviderInstruction(signingKey, { ...signed, signature: "0".repeat(64) }, owner)
        .ok,
    ).toBe(false);
  });

  it.layer(NodeServices.layer)("state persistence", (itLayer) => {
    itLayer.effect("persists connect and disconnect snapshots without secrets", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "sg-providers-test-" });

        const initial = yield* readGalaxyProvidersSnapshot(stateDir);
        expect(initial).toEqual(EMPTY_PROVIDERS_SNAPSHOT);

        const connected = yield* writeGalaxyProvidersSnapshot(stateDir, {
          revision: 1,
          updatedAt: 1700000001,
          providers: [
            {
              id: "practice",
              name: "Practice provider",
              category: "practice",
              icon: "practice",
              summary: "Built-in practice provider.",
              status: "connected",
              detail: "Connected on the website.",
              connectedAt: 1700000001,
              updatedAt: 1700000001,
            },
          ],
        });
        expect(connected.ok).toBe(true);

        const afterConnect = yield* readGalaxyProvidersSnapshot(stateDir);
        expect(afterConnect.providers).toHaveLength(1);
        expect(afterConnect.providers[0]?.status).toBe("connected");

        const disconnected = yield* writeGalaxyProvidersSnapshot(stateDir, {
          revision: 2,
          updatedAt: 1700000002,
          providers: [
            {
              id: "practice",
              name: "Practice provider",
              category: "practice",
              icon: "practice",
              summary: "Built-in practice provider.",
              status: "not_connected",
              detail: "",
              connectedAt: null,
              updatedAt: 1700000002,
            },
          ],
        });
        expect(disconnected.ok).toBe(true);

        const afterDisconnect = yield* readGalaxyProvidersSnapshot(stateDir);
        expect(afterDisconnect.providers[0]?.status).toBe("not_connected");

        const rejected = sanitizeGalaxyProvidersSnapshot({
          revision: 3,
          updatedAt: 1700000003,
          providers: [
            {
              id: "practice",
              name: "Practice provider",
              status: "connected",
              secret: "never-allowed",
            },
          ],
        });
        expect(rejected.ok).toBe(false);
      }),
    );
  });
});
