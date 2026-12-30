import { describe, expect, it } from "vite-plus/test";

import {
  connectedGalaxyProviders,
  needsAttentionGalaxyProviders,
  parseGalaxyProvidersSnapshot,
} from "./galaxyProvidersApi";

describe("galaxyProvidersApi", () => {
  it("parses snapshots and filters connected and needs-attention providers", () => {
    const connectedSnap = parseGalaxyProvidersSnapshot({
      revision: 1,
      updatedAt: 1700000001,
      providers: [
        {
          id: "practice",
          name: "Practice provider",
          category: "practice",
          icon: "practice",
          summary: "Built-in test provider.",
          status: "connected",
          statusLabel: "Connected",
          detail: "Synced",
          connectedAt: 1700000001,
          updatedAt: 1700000001,
        },
      ],
    });
    expect(connectedSnap).not.toBeNull();
    expect(connectedGalaxyProviders(connectedSnap!).map((p) => p.id)).toEqual(["practice"]);
    expect(needsAttentionGalaxyProviders(connectedSnap!)).toEqual([]);

    const disconnectedSnap = parseGalaxyProvidersSnapshot({
      revision: 2,
      updatedAt: 1700000002,
      providers: [
        {
          id: "practice",
          name: "Practice provider",
          category: "practice",
          icon: "practice",
          summary: "Built-in test provider.",
          status: "not_connected",
          statusLabel: "Not connected",
          detail: "",
          connectedAt: null,
          updatedAt: 1700000002,
        },
      ],
    });
    expect(connectedGalaxyProviders(disconnectedSnap!)).toEqual([]);

    const attentionSnap = parseGalaxyProvidersSnapshot({
      revision: 3,
      updatedAt: 1700000003,
      providers: [
        {
          id: "practice",
          name: "Practice provider",
          status: "needs_attention",
          detail: "Reconnect on website.",
        },
      ],
    });
    expect(needsAttentionGalaxyProviders(attentionSnap!).map((p) => p.id)).toEqual(["practice"]);
  });
});
