import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderSharing } from "@t3tools/contracts/providerSharing";
import { describe, expect, it } from "vite-plus/test";

import { sharingComputers } from "./sharingComputers";

const DESKTOP = EnvironmentId.make("desktop");
const LAPTOP = EnvironmentId.make("laptop");
const DECK = EnvironmentId.make("deck");

const NOTHING_SHARED: ProviderSharing = {
  self: null,
  providers: {},
  local: {},
  own: [],
  hub: null,
  machines: {},
};
const desktop: ProviderSharing = {
  ...NOTHING_SHARED,
  machines: {
    [LAPTOP]: { label: "Laptop", state: "waiting", syncedAt: null },
    [DECK]: { label: "Deck", state: "synced", syncedAt: 1 },
  },
};
const laptop: ProviderSharing = {
  ...NOTHING_SHARED,
  hub: { environmentId: DESKTOP, label: "Desktop" },
};
const known = (environmentId: EnvironmentId, label: string, providerSharing: ProviderSharing) => ({
  environmentId,
  label,
  serverConfig: { settings: { providerSharing } },
});
const environments = [known(DESKTOP, "Desktop", desktop), known(LAPTOP, "Laptop", laptop)];
const states = (computers: ReturnType<typeof sharingComputers>) =>
  computers.map(({ label, state, waitsFor }) => [label, state, waitsFor]);

describe("the computers sharing providers", () => {
  it("takes each one's state from the computer that keeps them in step", () => {
    const expected = [
      ["Desktop", "synced", "Desktop"],
      ["Laptop", "waiting", "Laptop"],
      ["Deck", "synced", "Deck"],
    ];
    const connectedIds = [DESKTOP, LAPTOP];
    for (const [environmentId, sharing] of [
      [DESKTOP, desktop],
      [LAPTOP, laptop],
    ] as const) {
      expect(
        states(sharingComputers({ environmentId, sharing, environments, connectedIds })),
      ).toEqual(expected);
    }
  });

  it("does not repeat what that computer last said once it is off", () => {
    expect(
      states(
        sharingComputers({
          environmentId: LAPTOP,
          sharing: laptop,
          environments,
          connectedIds: [LAPTOP],
        }),
      ),
    ).toEqual([
      ["Desktop", "waiting", "Desktop"],
      ["Laptop", "synced", "Desktop"],
      ["Deck", "waiting", "Desktop"],
    ]);
  });

  it("says nothing about a computer this app is not connected to", () => {
    expect(
      states(
        sharingComputers({
          environmentId: LAPTOP,
          sharing: laptop,
          environments: environments.slice(1),
          connectedIds: [LAPTOP],
        }),
      ),
    ).toEqual([
      ["Desktop", null, "Desktop"],
      ["Laptop", "synced", "Laptop"],
    ]);
  });
});
