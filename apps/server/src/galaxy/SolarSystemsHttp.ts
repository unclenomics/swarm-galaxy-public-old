import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { galaxyBoardOrigin } from "./boardConfig.ts";
import { buildGalaxyWorkspace, type BoardSolarSystemInput } from "./SolarSystems.ts";

const NO_STORE_HEADERS = {
  "cache-control": "private, no-store",
  pragma: "no-cache",
} as const;

const jsonNoStore = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE_HEADERS });

const readBoardSolarSystems = Effect.fn("SolarSystems.readBoardSolarSystems")(function* (
  boardOrigin: string | undefined,
) {
  if (!boardOrigin) {
    return [] as ReadonlyArray<BoardSolarSystemInput>;
  }
  const client = yield* HttpClient.HttpClient;
  const response = yield* client
    .execute(HttpClientRequest.get(`${boardOrigin}/api/solar-systems`))
    .pipe(Effect.timeout(Duration.seconds(2)), Effect.option);
  if (response._tag === "None" || response.value.status < 200 || response.value.status >= 300) {
    return [] as ReadonlyArray<BoardSolarSystemInput>;
  }
  const jsonOption = yield* response.value.json.pipe(Effect.option);
  if (
    jsonOption._tag === "None" ||
    typeof jsonOption.value !== "object" ||
    jsonOption.value === null
  ) {
    return [] as ReadonlyArray<BoardSolarSystemInput>;
  }
  const payload = jsonOption.value as Record<string, unknown>;
  const rawList = payload.solar_systems ?? payload.solarSystems;
  return Array.isArray(rawList) ? (rawList as ReadonlyArray<BoardSolarSystemInput>) : [];
});

export const layer = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const boardOrigin = yield* galaxyBoardOrigin.pipe(Effect.orElseSucceed(() => undefined));

    yield* router.add(
      "GET",
      "/api/galaxy/solar-systems",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessionOption = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
        if (sessionOption._tag === "None") {
          return jsonNoStore({ error: "Device approval and sign-in required." }, 401);
        }

        const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
        const descriptor = yield* serverEnvironment.getDescriptor;

        const peerLinks = yield* Effect.serviceOption(PeerLinks.PeerLinks);
        const peers =
          peerLinks._tag === "Some"
            ? yield* peerLinks.value.list.pipe(Effect.orElseSucceed(() => []))
            : [];

        const boardSystems = yield* readBoardSolarSystems(boardOrigin);

        const workspace = buildGalaxyWorkspace({
          local: {
            environmentId: descriptor.environmentId,
            label: descriptor.label,
            os: descriptor.platform.os,
          },
          peers: peers.map((peer) => ({
            environmentId: peer.environmentId,
            label: peer.label,
            status: peer.status,
            lastError: peer.lastError,
          })),
          boardSystems,
        });

        return jsonNoStore({ ok: true, ...workspace });
      }),
    );
  }),
);
