import { createHash } from "node:crypto";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { requestUrl } from "../requestUrl.ts";
import {
  getGalaxyAccountStatus,
  normalizeDeviceKey,
  signInGalaxyAccount,
  signOutGalaxyAccount,
} from "./GalaxyAccount.ts";

const NO_STORE_HEADERS = {
  "cache-control": "private, no-store",
  pragma: "no-cache",
} as const;

const jsonNoStore = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE_HEADERS });

const authenticateLocalSession = Effect.fn("authenticateGalaxyAccountRequest")(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  return yield* auth.authenticateHttpRequest(request).pipe(
    Effect.map((session) => ({ ok: true as const, session })),
    Effect.orElseSucceed(() => ({
      ok: false as const,
      response: jsonNoStore({ error: "Sign in to the local app first." }, 401),
    })),
  );
});

const deviceKeyFromRequest = (
  request: HttpServerRequest.HttpServerRequest,
  fallbackSessionId: string,
  bodyDeviceKey?: unknown,
): string => {
  // A browser-selected label must never select another local session's credentials.
  const scope = (key: string) =>
    createHash("sha256")
      .update(JSON.stringify([fallbackSessionId, key]))
      .digest("hex");
  if (typeof bodyDeviceKey === "string" && bodyDeviceKey.trim()) {
    return scope(normalizeDeviceKey(bodyDeviceKey, fallbackSessionId));
  }
  const url = requestUrl(request);
  const queryKey = url._tag === "Some" ? url.value.searchParams.get("deviceKey") : null;
  return scope(normalizeDeviceKey(queryKey, fallbackSessionId));
};

export const layer = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;

    yield* router.add(
      "GET",
      "/api/galaxy/account",
      Effect.gen(function* () {
        const authResult = yield* authenticateLocalSession();
        if (!authResult.ok) {
          return authResult.response;
        }
        const request = yield* HttpServerRequest.HttpServerRequest;
        const deviceKey = deviceKeyFromRequest(request, authResult.session.sessionId);
        const status = yield* getGalaxyAccountStatus(config.stateDir, deviceKey);
        return jsonNoStore(status);
      }),
    );

    yield* router.add(
      "POST",
      "/api/galaxy/account/sign-in",
      Effect.gen(function* () {
        const authResult = yield* authenticateLocalSession();
        if (!authResult.ok) {
          return authResult.response;
        }
        const request = yield* HttpServerRequest.HttpServerRequest;
        const bodyOption = yield* request.json.pipe(Effect.option);
        if (
          bodyOption._tag === "None" ||
          typeof bodyOption.value !== "object" ||
          bodyOption.value === null
        ) {
          return jsonNoStore({ error: "Invalid sign-in request." }, 400);
        }
        const body = bodyOption.value as Record<string, unknown>;
        const deviceKey = deviceKeyFromRequest(
          request,
          authResult.session.sessionId,
          body.deviceKey,
        );
        const result = yield* signInGalaxyAccount(config.stateDir, deviceKey, {
          siteUrl: typeof body.siteUrl === "string" ? body.siteUrl : "",
          email: typeof body.email === "string" ? body.email : "",
          password: typeof body.password === "string" ? body.password : "",
          ...(typeof body.deviceName === "string" ? { deviceName: body.deviceName } : {}),
        });
        if (!result.ok) {
          return jsonNoStore({ error: result.error }, result.httpStatus);
        }
        return jsonNoStore(result.status);
      }),
    );

    yield* router.add(
      "POST",
      "/api/galaxy/account/sign-out",
      Effect.gen(function* () {
        const authResult = yield* authenticateLocalSession();
        if (!authResult.ok) {
          return authResult.response;
        }
        const request = yield* HttpServerRequest.HttpServerRequest;
        const bodyOption = yield* request.json.pipe(Effect.option);
        const body =
          bodyOption._tag === "Some" &&
          typeof bodyOption.value === "object" &&
          bodyOption.value !== null
            ? (bodyOption.value as Record<string, unknown>)
            : {};
        const deviceKey = deviceKeyFromRequest(
          request,
          authResult.session.sessionId,
          body.deviceKey,
        );
        const status = yield* signOutGalaxyAccount(config.stateDir, deviceKey);
        if (status.signedIn) return jsonNoStore({ error: "Could not reach the website." }, 503);
        return jsonNoStore(status);
      }),
    );
  }),
);
