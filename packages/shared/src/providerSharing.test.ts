import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { resolveProviderInstanceEnabled, ServerSettings } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  absorbProviderChanges,
  mergeSharedProviders,
  setSharedProviderOff,
  shareOwnProvider,
  startProviderSharing,
} from "./providerSharing.ts";

const settingsWith = Schema.decodeUnknownSync(ServerSettings);
const id = (value: string) => ProviderInstanceId.make(value);
const DESKTOP = EnvironmentId.make("desktop");
const DECK = EnvironmentId.make("deck");
const LAPTOP = EnvironmentId.make("laptop");

const desktop = settingsWith({
  providerInstances: {
    codex: { driver: "codex" },
    muse: {
      driver: "muse",
      displayName: "Muse Code",
      enabled: true,
      config: { binaryPath: "C:/muse" },
    },
    opencode_opencodego: { driver: "opencode", displayName: "OpenCodeGO", enabled: true },
    opencode_alibabe: { driver: "opencode", displayName: "Alibabe-QWEN", enabled: true },
  },
  providerModelPreferences: {
    opencode_opencodego: { hiddenModels: ["alibaba/a", "zai/b"], modelOrder: [] },
  },
});
const deck = settingsWith({
  providerInstances: {
    opencode_kimi: {
      driver: "opencode",
      displayName: "OpenCodeGO",
      enabled: true,
      environment: [{ name: "KEY", value: "deck-secret", sensitive: true }],
      config: { allowedProviders: ["opencode-go"] },
    },
    opencode_inshallaalibaba: { driver: "opencode", displayName: "InshallaAlibaba", enabled: true },
    acpRegistry_qwen_code: {
      driver: "acpRegistry",
      displayName: "Qwen Code",
      enabled: true,
      config: { agentId: "qwen" },
    },
  },
});

const started = startProviderSharing(desktop, DESKTOP, 1_000);
const exchange = (
  a: ServerSettings,
  aId: EnvironmentId,
  b: ServerSettings,
  bId: EnvironmentId,
  now: number,
) => {
  const nextB = mergeSharedProviders(b, bId, a.providerSharing.providers, now);
  return [mergeSharedProviders(a, aId, nextB.providerSharing.providers, now), nextB] as const;
};
const isOn = (settings: ServerSettings, instance: string) =>
  resolveProviderInstanceEnabled(settings.providerInstances[id(instance)]!);

describe("sharing providers", () => {
  it("matches one service under different ids and keeps each machine's sign-in", () => {
    const [, onDeck] = exchange(started, DESKTOP, deck, DECK, 2_000);
    expect(onDeck.providerSharing.local[id("opencode_opencodego")]).toBe("opencode_kimi");
    expect(onDeck.providerInstances[id("opencode_opencodego")]).toBeUndefined();
    expect(onDeck.providerInstances[id("opencode_kimi")]).toEqual(
      deck.providerInstances[id("opencode_kimi")],
    );
    expect(onDeck.providerModelPreferences?.[id("opencode_kimi")]?.hiddenModels).toEqual([
      "alibaba/a",
      "zai/b",
    ]);
    // Missing ones arrive without anything private; unmatched ones stay the Deck's own.
    expect(onDeck.providerInstances[id("muse")]).toEqual({
      driver: "muse",
      displayName: "Muse Code",
      enabled: true,
    });
    expect(onDeck.providerSharing.own).toEqual(["opencode_inshallaalibaba"]);
    expect(onDeck.providerInstances[id("acpRegistry_qwen_code")]).toEqual(
      deck.providerInstances[id("acpRegistry_qwen_code")],
    );
  });

  it("never puts a secret, variable or path in the shared list", () => {
    const list = JSON.stringify([
      started.providerSharing,
      startProviderSharing(deck, DECK, 1).providerSharing,
    ]);
    expect(list).not.toContain("deck-secret");
    expect(list).not.toContain("KEY");
    expect(list).not.toContain("C:/muse");
  });

  it("carries a rename, a switch and a hidden model from any machine to all of them", () => {
    let [hub, onDeck] = exchange(started, DESKTOP, deck, DECK, 2_000);
    let laptop: ServerSettings;
    [hub, laptop] = exchange(hub, DESKTOP, settingsWith({}), LAPTOP, 2_000);
    const edited = {
      ...laptop,
      providerInstances: {
        ...laptop.providerInstances,
        [id("opencode_opencodego")]: {
          ...laptop.providerInstances[id("opencode_opencodego")]!,
          displayName: "Go",
        },
        [id("codex")]: { driver: laptop.providerInstances[id("muse")]!.driver, enabled: false },
      },
      providerModelPreferences: {
        ...laptop.providerModelPreferences,
        [id("opencode_opencodego")]: { hiddenModels: ["zai/b"], modelOrder: ["x"] },
      },
    } as ServerSettings;
    [hub, laptop] = exchange(hub, DESKTOP, edited, LAPTOP, 3_000);
    [hub, onDeck] = exchange(hub, DESKTOP, onDeck, DECK, 3_000);
    for (const [settings, instance] of [
      [hub, "opencode_opencodego"],
      [onDeck, "opencode_kimi"],
    ] as const) {
      expect(settings.providerInstances[id(instance)]?.displayName).toBe("Go");
      expect(settings.providerModelPreferences?.[id(instance)]).toEqual({
        hiddenModels: ["zai/b"],
        modelOrder: ["x"],
      });
      expect(isOn(settings, "codex")).toBe(false);
    }
  });

  it("lets the later change win after a machine was away, even with a slow clock", () => {
    let [hub, laptop] = exchange(started, DESKTOP, settingsWith({}), LAPTOP, 2_000);
    const rename = (settings: ServerSettings, displayName: string, now: number) =>
      absorbProviderChanges(
        {
          ...settings,
          providerInstances: {
            ...settings.providerInstances,
            [id("muse")]: { ...settings.providerInstances[id("muse")]!, displayName },
          },
        },
        now,
      );
    laptop = rename(laptop, "Old", 5_000);
    hub = rename(hub, "New", 6_000);
    [hub, laptop] = exchange(hub, DESKTOP, laptop, LAPTOP, 7_000);
    expect(laptop.providerInstances[id("muse")]?.displayName).toBe("New");
    laptop = rename(laptop, "Newest", 10);
    [hub, laptop] = exchange(hub, DESKTOP, laptop, LAPTOP, 7_100);
    expect(hub.providerInstances[id("muse")]?.displayName).toBe("Newest");
  });

  it("keeps a provider off on one machine only", () => {
    const off = setSharedProviderOff(
      started,
      { provider: id("muse"), environmentId: LAPTOP, off: true },
      1_500,
    );
    const [hub, laptop] = exchange(off, DESKTOP, settingsWith({}), LAPTOP, 2_000);
    expect(isOn(hub, "muse")).toBe(true);
    expect(isOn(laptop, "muse")).toBe(false);
    const on = setSharedProviderOff(
      hub,
      { provider: id("muse"), environmentId: LAPTOP, off: false },
      2_500,
    );
    expect(isOn(exchange(on, DESKTOP, laptop, LAPTOP, 3_000)[1], "muse")).toBe(true);
  });

  it("respects a switch turned off by hand before joining", () => {
    const [hub, laptop] = exchange(
      started,
      DESKTOP,
      settingsWith({ providerInstances: { muse: { driver: "muse", enabled: false } } }),
      LAPTOP,
      2_000,
    );
    expect(isOn(laptop, "muse")).toBe(false);
    expect(isOn(hub, "muse")).toBe(true);
    expect(hub.providerSharing.providers[id("muse")]?.offOn.value).toEqual([LAPTOP]);
  });

  it("removes a provider from one machine without touching the others", () => {
    let [hub, onDeck] = exchange(started, DESKTOP, deck, DECK, 2_000);
    const { [id("opencode_kimi")]: _removed, ...providerInstances } = onDeck.providerInstances;
    [hub, onDeck] = exchange(hub, DESKTOP, { ...onDeck, providerInstances }, DECK, 3_000);
    expect(isOn(hub, "opencode_opencodego")).toBe(true);
    [, onDeck] = exchange(hub, DESKTOP, onDeck, DECK, 4_000);
    expect(Object.keys(onDeck.providerInstances)).not.toContain("opencode_kimi");
    expect(Object.keys(onDeck.providerInstances)).not.toContain("opencode_opencodego");
  });

  it("joins a machine's own provider to the shared one it is", () => {
    const [, onDeck] = exchange(started, DESKTOP, deck, DECK, 2_000);
    const joined = shareOwnProvider(
      onDeck,
      { instanceId: id("opencode_inshallaalibaba"), as: id("opencode_alibabe") },
      3_000,
    );
    expect(joined.providerInstances[id("opencode_inshallaalibaba")]?.displayName).toBe(
      "Alibabe-QWEN",
    );
    expect(Object.keys(joined.providerInstances)).not.toContain("opencode_alibabe");
    expect(joined.providerSharing.own).toEqual([]);
  });

  it("keeps the copy sharing added once this machine has set it up", () => {
    const [, onDeck] = exchange(started, DESKTOP, deck, DECK, 2_000);
    const added = id("opencode_alibabe");
    const setUp = {
      ...onDeck,
      providerInstances: {
        ...onDeck.providerInstances,
        [added]: {
          ...onDeck.providerInstances[added]!,
          environment: [{ name: "QWEN_KEY", value: "deck-only", sensitive: true }],
        },
      },
    };
    const joined = shareOwnProvider(
      setUp,
      { instanceId: id("opencode_inshallaalibaba"), as: added },
      3_000,
    );
    expect(joined.providerInstances[added]?.environment).toHaveLength(1);
    expect(joined.providerSharing.own).toEqual([added]);
  });

  it("settles: a second exchange changes nothing", () => {
    const [hub, onDeck] = exchange(started, DESKTOP, deck, DECK, 2_000);
    const [hubAgain, deckAgain] = exchange(hub, DESKTOP, onDeck, DECK, 9_000);
    expect(hubAgain).toBe(hub);
    expect(deckAgain).toBe(onDeck);
  });
});
