import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  PEER_LINK_PROVIDERS_ROUTE,
  ProviderSharingExchange,
  type ProviderSharingMachine,
  type SharedProviders,
} from "@t3tools/contracts/providerSharing";
import {
  absorbProviderChanges,
  mergeSharedProviders,
  sameSharing,
  startProviderSharing,
} from "@t3tools/shared/providerSharing";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PeerLinks from "./PeerLinks.ts";

/** How often a linked machine is asked for its own changes, and an absent one is tried again. */
const EXCHANGE_INTERVAL = Duration.seconds(20);
/** Lets a burst of clicks, such as hiding several models, go out as one exchange. */
const CHANGE_SETTLE = Duration.millis(400);
const NO_STORE = { "cache-control": "no-store" };

const refusal = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: NO_STORE });

/**
 * The linked side: takes the caller's shared list and answers with the result. A full-access link
 * already runs agents here as this machine's user, so it may change these settings; a lesser link
 * and a browser may not.
 */
const accept = Effect.fn("ProviderSharing.accept")(function* (
  environment: ServerEnvironment.ServerEnvironment["Service"],
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.headers.origin !== undefined) return refusal(403, "origin_not_allowed");
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const settings = yield* ServerSettings.ServerSettingsService;
  const caller = yield* auth.authenticateMcpClient(request).pipe(Effect.option);
  if (Option.isNone(caller)) return refusal(401, "unauthorized");
  if (!caller.value.peerLink) return refusal(403, "not_a_link_session");
  if (caller.value.access !== "full-access") return refusal(403, "not_a_full_access_link");
  if (settings.managedPolicy?.limits?.linkedEnvironments === false) {
    return refusal(403, "linked_environments_off");
  }
  const body = yield* HttpServerRequest.schemaBodyJson(ProviderSharingExchange).pipe(Effect.option);
  if (Option.isNone(body)) return refusal(400, "invalid_request");
  const { from, providers } = body.value;
  const descriptor = yield* environment.getDescriptor;
  const self = descriptor.environmentId;
  const now = yield* Clock.currentTimeMillis;
  const saved = yield* settings
    .updateProviderSharing((current) => {
      const merged = mergeSharedProviders(current, self, providers, now);
      const { hub, machines } = merged.providerSharing;
      // Two machines that link each other have no hub between them.
      if (
        Object.keys(machines).length > 0 ||
        (hub?.environmentId === from.environmentId && hub.label === from.label)
      ) {
        return merged;
      }
      return { ...merged, providerSharing: { ...merged.providerSharing, hub: from } };
    })
    .pipe(
      Effect.tapError((cause) => Effect.logWarning("Could not save shared providers.", { cause })),
      Effect.option,
    );
  if (Option.isNone(saved)) return refusal(500, "settings_write_failed");
  return HttpServerResponse.jsonUnsafe(
    {
      from: { environmentId: self, label: descriptor.label },
      providers: saved.value.providerSharing.providers,
    } satisfies ProviderSharingExchange,
    { headers: NO_STORE },
  );
});

export const routeLayer = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const environment = yield* ServerEnvironment.ServerEnvironment;
    yield* router.add("POST", PEER_LINK_PROVIDERS_ROUTE, accept(environment));
  }),
);

type ExchangeResult =
  | { readonly state: "outdated" | "waiting" }
  | { readonly state: "synced"; readonly answer: ProviderSharingExchange };

const make = Effect.gen(function* () {
  const links = yield* PeerLinks.PeerLinks;
  if (links.disabled !== undefined) return;
  const settings = yield* ServerSettings.ServerSettingsService;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const httpClient = yield* HttpClient.HttpClient;

  const exchange = Effect.fn("ProviderSharing.exchange")(function* (
    environmentId: EnvironmentId,
    ours: ProviderSharingExchange,
  ): Effect.fn.Return<ExchangeResult> {
    const resolved = yield* links.resolve(environmentId).pipe(Effect.option);
    if (Option.isNone(resolved)) return { state: "waiting" };
    if (resolved.value.capabilities.linkProviderSharing !== true) return { state: "outdated" };
    const { url, token } = resolved.value;
    const answer = yield* HttpClientRequest.post(`${url}${PEER_LINK_PROVIDERS_ROUTE}`).pipe(
      HttpClientRequest.setHeaders({ authorization: `Bearer ${token}` }),
      HttpClientRequest.bodyJson(ours),
      Effect.flatMap(httpClient.execute),
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(ProviderSharingExchange)),
      Effect.timeout(PeerLinks.probeTimeout(url)),
      Effect.tapError((cause) =>
        Effect.logDebug("A linked machine did not take the shared providers.", {
          environmentId,
          cause,
        }),
      ),
      Effect.option,
    );
    return Option.isNone(answer) ? { state: "waiting" } : { state: "synced", answer: answer.value };
  });

  /**
   * One exchange with every full-access link. Changes that come back wake the next one, which
   * passes them on to the others.
   */
  const round = Effect.gen(function* () {
    const names = yield* links.names;
    const found = yield* Effect.forEach(names, ({ environmentId }) => links.get(environmentId));
    const peers = found.flatMap(Option.toArray).filter((link) => link.access === "full-access");
    const known = (yield* settings.getSettings).providerSharing;
    if (peers.length === 0 && Object.keys(known.machines).length === 0) return;
    const descriptor = yield* environment.getDescriptor;
    const self = descriptor.environmentId;
    const startedAt = yield* Clock.currentTimeMillis;
    const { providerSharing: sent } = yield* settings.updateProviderSharing((current) =>
      startProviderSharing(current, self, startedAt),
    );
    const ours = {
      from: { environmentId: self, label: descriptor.label },
      providers: sent.providers,
    };
    const results = yield* Effect.forEach(
      peers,
      (link) => exchange(link.environmentId, ours).pipe(Effect.map((result) => ({ link, result }))),
      { concurrency: "unbounded" },
    );
    const now = yield* Clock.currentTimeMillis;
    yield* settings.updateProviderSharing((current) => {
      let next = current;
      const machines: Record<string, ProviderSharingMachine> = {};
      for (const { link, result } of results) {
        const before = current.providerSharing.machines[link.environmentId];
        if (result.state === "synced") {
          next = mergeSharedProviders(next, self, result.answer.providers, now);
        }
        machines[link.environmentId] =
          before !== undefined && before.state === result.state && before.label === link.label
            ? before
            : {
                label: link.label,
                state: result.state,
                syncedAt: result.state === "synced" ? now : (before?.syncedAt ?? null),
              };
      }
      return sameSharing(machines, current.providerSharing.machines)
        ? next
        : { ...next, providerSharing: { ...next.providerSharing, machines } };
    });
  });

  const wake = yield* Queue.sliding<void>(1);
  const changes = yield* settings.subscribeChanges;
  // Stamps a change when it is made, so one made while the others are away still counts as newer.
  let last: SharedProviders | null = null;
  yield* changes.pipe(
    Stream.debounce(CHANGE_SETTLE),
    Stream.runForEach((current) =>
      Effect.gen(function* () {
        if (current.providerSharing.self === null) return;
        const now = yield* Clock.currentTimeMillis;
        const saved = yield* settings.updateProviderSharing((latest) =>
          absorbProviderChanges(latest, now),
        );
        const { providers } = saved.providerSharing;
        if (sameSharing(providers, last)) return;
        last = providers;
        yield* Queue.offer(wake, undefined);
      }).pipe(Effect.ignoreCause({ log: true })),
    ),
    Effect.forkScoped,
  );

  yield* settings.ready;
  yield* round.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not share providers with linked machines.", { cause }),
    ),
    Effect.andThen(Queue.take(wake).pipe(Effect.timeoutOption(EXCHANGE_INTERVAL))),
    Effect.forever,
    Effect.forkScoped,
  );
});

/** Keeps the providers of every full-access linked machine in step with this one's. */
export const layer = Layer.effectDiscard(make);
