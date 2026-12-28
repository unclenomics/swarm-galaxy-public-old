import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { PEER_LINK_PROVIDERS_ROUTE } from "@t3tools/contracts/providerSharing";
import type { ServerSettings as ServerSettingsType } from "@t3tools/contracts/settings";
import { sameSharing } from "@t3tools/shared/providerSharing";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as PeerLinks from "./PeerLinks.ts";
import { descriptorOf, layerLinkingEnvironment, linkTo, servePeer } from "./PeerLinks.testkit.ts";
import * as ProviderSharing from "./ProviderSharing.ts";
import * as ServerSettings from "../serverSettings.ts";

const desktop = descriptorOf("environment-desktop", "Desktop", { linkProviderSharing: true });
const laptop = descriptorOf("environment-laptop", "Laptop", { linkProviderSharing: true });
const deck = descriptorOf("environment-deck", "Deck", { linkProviderSharing: true });
const old = descriptorOf("environment-old", "Old");
const muse = ProviderInstanceId.make("muse");
const driver = ProviderDriverKind.make("muse");

/** A linked machine on a server of its own. */
const serve = (descriptor: typeof laptop, routes = ProviderSharing.routeLayer) =>
  Layer.build(Layer.fresh(NodeHttpServer.layerTest)).pipe(
    Effect.flatMap((server) =>
      servePeer(descriptor, Layer.empty, routes).pipe(Effect.provide(server)),
    ),
  );

const named = (displayName: string) => ({
  operation: "upsert" as const,
  instanceId: muse,
  instance: { driver, displayName, enabled: true },
});

type Settings = ServerSettings.ServerSettingsService["Service"];

/** Waits for the save that makes `read` answer `expected`; the test times out if none does. */
const reaches = Effect.fnUntraced(function* <A>(
  settings: Settings,
  read: (current: ServerSettingsType) => A,
  expected: A,
) {
  const holds = (current: ServerSettingsType) => sameSharing(read(current), expected);
  const changes = yield* settings.subscribeChanges;
  if (holds(yield* settings.getSettings)) return;
  yield* changes.pipe(Stream.filter(holds), Stream.runHead);
}, Effect.scoped);

const museName = (current: ServerSettingsType) => current.providerInstances[muse]?.displayName;

it.live("passes a change made on any machine to every linked one", () =>
  Effect.gen(function* () {
    const laptopPeer = yield* serve(laptop);
    const deckPeer = yield* serve(deck);
    const oldPeer = yield* serve(old, Layer.empty as typeof ProviderSharing.routeLayer);
    yield* Effect.gen(function* () {
      const links = yield* PeerLinks.PeerLinks;
      const settings = yield* ServerSettings.ServerSettingsService;
      yield* linkTo(links, laptopPeer, "full-access");
      yield* linkTo(links, deckPeer, "full-access");
      yield* linkTo(links, oldPeer, "full-access");
      yield* settings.updateProviderInstance(named("Muse Code"));
      yield* Effect.gen(function* () {
        yield* reaches(laptopPeer.settings, museName, "Muse Code");
        yield* reaches(deckPeer.settings, museName, "Muse Code");
        yield* reaches(
          settings,
          (current) =>
            Object.values(current.providerSharing.machines)
              .map(({ label, state }) => `${label} ${state}`)
              .toSorted(),
          ["Deck synced", "Laptop synced", "Old outdated"],
        );
        expect((yield* laptopPeer.settings.getSettings).providerSharing.hub).toEqual({
          environmentId: desktop.environmentId,
          label: "Desktop",
        });
        // Made on the laptop; the desktop hands it on to the Deck.
        yield* laptopPeer.settings.updateProviderInstance(named("Renamed on laptop"));
        yield* settings.updateSettings({
          setModelsHidden: [{ provider: muse, model: "muse-small", hidden: true }],
        });
        yield* reaches(settings, museName, "Renamed on laptop");
        yield* reaches(deckPeer.settings, museName, "Renamed on laptop");
        yield* reaches(
          deckPeer.settings,
          (current) => current.providerModelPreferences?.[muse]?.hiddenModels,
          ["muse-small"],
        );
      }).pipe(Effect.provide(ProviderSharing.layer.pipe(Layer.provide(FetchHttpClient.layer))));
    }).pipe(Effect.provide(layerLinkingEnvironment(desktop)));
  }).pipe(Effect.scoped),
);

it.live("accepts only a full-access link, and never a browser", () =>
  Effect.gen(function* () {
    const peer = yield* serve(laptop);
    const post = (headers: Record<string, string>) =>
      HttpClientRequest.post(`${peer.url}${PEER_LINK_PROVIDERS_ROUTE}`).pipe(
        HttpClientRequest.setHeaders(headers),
        HttpClientRequest.bodyJson({
          from: { environmentId: desktop.environmentId, label: "Desktop" },
          providers: {},
        }),
        Effect.flatMap(HttpClient.execute),
        Effect.map((response) => response.status),
        Effect.provide(FetchHttpClient.layer),
      );
    expect(yield* post({})).toBe(401);
    yield* Effect.gen(function* () {
      const links = yield* PeerLinks.PeerLinks;
      for (const [access, status] of [
        ["auto", 403],
        ["full-access", 200],
      ] as const) {
        yield* linkTo(links, peer, access);
        const { token } = yield* links.resolve(laptop.environmentId);
        expect(yield* post({ authorization: `Bearer ${token}` })).toBe(status);
        expect(
          yield* post({ authorization: `Bearer ${token}`, origin: "https://example.com" }),
        ).toBe(403);
      }
    }).pipe(Effect.provide(layerLinkingEnvironment(desktop)));
  }).pipe(Effect.scoped),
);
