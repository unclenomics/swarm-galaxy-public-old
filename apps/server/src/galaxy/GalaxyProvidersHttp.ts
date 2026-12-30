// oxlint-disable-next-line effecttsgo/node-builtin-import -- timing-safe bearer comparison for local provider sync
import * as NodeCrypto from "node:crypto";

import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import {
  readGalaxyProvidersSnapshot,
  verifySignedProviderInstruction,
  writeGalaxyProvidersSnapshot,
} from "./GalaxyProviders.ts";

const NO_STORE_HEADERS = {
  "cache-control": "private, no-store",
  pragma: "no-cache",
} as const;

const jsonNoStore = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE_HEADERS });

const authenticateApprovedSession = Effect.fn("authenticateGalaxyProvidersRequest")(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  return yield* auth.authenticateHttpRequest(request).pipe(
    Effect.map((session) => ({ ok: true as const, session })),
    Effect.orElseSucceed(() => ({
      ok: false as const,
      response: jsonNoStore({ error: "Device approval and sign-in required." }, 401),
    })),
  );
});

const SyncTokenConfig = Config.Redacted("SWARM_GALAXY_PROVIDER_SYNC_TOKEN").pipe(
  Config.withDefault(Redacted.make("")),
);
const SyncKeyConfig = Config.Redacted("SWARM_GALAXY_PROVIDER_SYNC_KEY").pipe(
  Config.withDefault(Redacted.make("")),
);
const AccountOwnerConfig = Config.String("SWARM_GALAXY_ACCOUNT_OWNER").pipe(Config.withDefault(""));

function matchesBearerToken(
  request: HttpServerRequest.HttpServerRequest,
  expected: string,
): boolean {
  const trimmedExpected = expected.trim();
  if (!trimmedExpected) return false;
  const header = request.headers.authorization;
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
  const actual = header.slice(7).trim();
  const a = Buffer.from(actual, "utf8");
  const b = Buffer.from(trimmedExpected, "utf8");
  return a.length === b.length && NodeCrypto.timingSafeEqual(a, b);
}

export const layer = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;

    yield* router.add(
      "GET",
      "/api/galaxy/providers",
      Effect.gen(function* () {
        const authResult = yield* authenticateApprovedSession();
        if (!authResult.ok) {
          return authResult.response;
        }
        const snapshot = yield* readGalaxyProvidersSnapshot(config.stateDir);
        return jsonNoStore(snapshot);
      }),
    );

    yield* router.add(
      "POST",
      "/api/galaxy/providers/sync",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const bodyOption = yield* request.json.pipe(Effect.option);
        if (
          bodyOption._tag === "None" ||
          typeof bodyOption.value !== "object" ||
          bodyOption.value === null
        ) {
          return jsonNoStore({ error: "Invalid provider sync body." }, 400);
        }
        const body = bodyOption.value as Record<string, unknown>;
        const signingKey = Redacted.value(yield* SyncKeyConfig).trim();
        const expectedOwner = (yield* AccountOwnerConfig).trim() || undefined;
        const syncToken = Redacted.value(yield* SyncTokenConfig);

        let payloadToWrite: unknown = body;
        if (body.kind === "provider_update" && signingKey) {
          const verified = verifySignedProviderInstruction(signingKey, body, expectedOwner);
          if (!verified.ok) {
            return jsonNoStore({ error: verified.error }, 403);
          }
          payloadToWrite = verified.payload;
        } else if (!matchesBearerToken(request, syncToken)) {
          const authResult = yield* authenticateApprovedSession();
          if (!authResult.ok) {
            return authResult.response;
          }
        }

        const result = yield* writeGalaxyProvidersSnapshot(config.stateDir, payloadToWrite);
        if (!result.ok) {
          return jsonNoStore({ error: result.error }, result.httpStatus);
        }
        return jsonNoStore({ ok: true, ...result.snapshot });
      }),
    );
  }),
);
