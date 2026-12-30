import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { normalizeAccountSiteOrigin } from "./GalaxyAccount.ts";
import * as GalaxyAccountHttp from "./GalaxyAccountHttp.ts";

const layerAuth = EnvironmentAuth.layer.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-galaxy-account-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

interface FakeRemoteDevice {
  readonly id: string;
  readonly name: string;
  readonly token: string;
  revoked: boolean;
}

const makeFixture = Effect.fn("makeAccountFixture")(function* () {
  const clock = yield* Clock.Clock;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const config = yield* ServerConfig.ServerConfig;
  const devices: FakeRemoteDevice[] = [];
  let nextDeviceNum = 1;

  const client = HttpClient.make((request) => {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/_private/app/sign-in") {
      const rawBody =
        request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "{}";
      const parsed = JSON.parse(rawBody) as {
        email?: string;
        password?: string;
        deviceName?: string;
      };
      if (parsed.email !== "pilot@example.test" || parsed.password !== "correct-horse-battery") {
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify({ error: "Check your email and passphrase." }), {
              status: 401,
              headers: { "content-type": "application/json" },
            }),
          ),
        );
      }
      const id = `dev-${nextDeviceNum++}`;
      const token = `secret-token-${id}`;
      const name = parsed.deviceName || "Swarm Galaxy app";
      devices.push({ id, name, token, revoked: false });
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(
            JSON.stringify({
              account: {
                id: "1234567890abcdef12345678",
                email: "pilot@example.test",
                name: "pilot@example.test",
                server: "https://1234567890abcdef12345678.studio.test:8443",
              },
              device: { id, name },
              launch: "a".repeat(43),
              token,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        ),
      );
    }

    if (request.method === "GET" && url.pathname === "/_private/app/me") {
      const authHeader = request.headers.authorization ?? "";
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
      const found = devices.find((d) => d.token === token && !d.revoked);
      if (!found) {
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify({ error: "Sign in again." }), {
              status: 401,
              headers: { "content-type": "application/json" },
            }),
          ),
        );
      }
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(
            JSON.stringify({
              account: {
                id: "1234567890abcdef12345678",
                email: "pilot@example.test",
                name: "pilot@example.test",
                server: "https://1234567890abcdef12345678.studio.test:8443",
              },
              device: { id: found.id, name: found.name },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        ),
      );
    }

    if (request.method === "POST" && url.pathname === "/_private/app/sign-out") {
      const authHeader = request.headers.authorization ?? "";
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
      const found = devices.find((d) => d.token === token);
      if (found) {
        found.revoked = true;
      }
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify({ signedOut: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      );
    }

    return Effect.succeed(
      HttpClientResponse.fromWeb(request, new Response("Not Found", { status: 404 })),
    );
  });

  const { handler } = yield* Effect.acquireRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(
        GalaxyAccountHttp.layer.pipe(
          Layer.provideMerge(Layer.succeed(Clock.Clock, clock)),
          Layer.provideMerge(Layer.succeed(EnvironmentAuth.EnvironmentAuth, auth)),
          Layer.provideMerge(Layer.succeed(ServerConfig.ServerConfig, config)),
          Layer.provideMerge(Layer.succeed(HttpClient.HttpClient, client)),
          Layer.provideMerge(NodeServices.layer),
        ),
      ),
    ),
    ({ dispose }) => Effect.promise(dispose),
  );

  const session = yield* auth.issueSession({
    label: "Test Desktop",
    scopes: [AuthOrchestrationOperateScope],
  });
  const bearer = session.token;

  return { handler, bearer, devices };
});

it.layer(layerAuth)("GalaxyAccountHttp", (it) => {
  it.effect("protects local account storage from unauthenticated requests", () =>
    Effect.gen(function* () {
      const { handler } = yield* makeFixture();
      const res = yield* Effect.promise(() =>
        handler(new Request("http://127.0.0.1/api/galaxy/account")),
      );
      expect(res.status).toBe(401);
    }),
  );

  it.effect("signs in two devices with the same account and handles website device removal", () =>
    Effect.gen(function* () {
      const { handler, bearer, devices } = yield* makeFixture();
      const headers = {
        authorization: `Bearer ${bearer}`,
        "content-type": "application/json",
      };

      // Rejects non-HTTPS remote site URL.
      expect(normalizeAccountSiteOrigin("http://studio.test:8443")).toBeNull();
      expect(normalizeAccountSiteOrigin("https://studio.test:8443/join")).toBe(
        "https://studio.test:8443",
      );

      // Sign in on Desktop and Steam Deck.
      const desktopRes = yield* Effect.promise(() =>
        handler(
          new Request("http://127.0.0.1/api/galaxy/account/sign-in", {
            method: "POST",
            headers,
            body: JSON.stringify({
              deviceKey: "desktop-pc",
              siteUrl: "https://studio.test:8443",
              email: "pilot@example.test",
              password: "correct-horse-battery",
              deviceName: "Desktop PC",
            }),
          }),
        ),
      );
      expect(desktopRes.status).toBe(200);
      const desktopBody = (yield* Effect.promise(() => desktopRes.json())) as Record<
        string,
        unknown
      >;
      expect(desktopBody.signedIn).toBe(true);
      expect(desktopBody.workspaceUrl).toBe(
        "https://1234567890abcdef12345678.studio.test:8443/_private/open#" + "a".repeat(43),
      );
      expect(desktopBody).not.toHaveProperty("token");
      expect((desktopBody.account as Record<string, unknown>).name).toBe("pilot@example.test");

      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const other = yield* auth.issueSession({
        label: "Separate session",
        scopes: [AuthOrchestrationOperateScope],
      });
      const isolated = yield* Effect.promise(() =>
        handler(
          new Request("http://127.0.0.1/api/galaxy/account?deviceKey=desktop-pc", {
            headers: { authorization: `Bearer ${other.token}` },
          }),
        ),
      );
      expect(yield* Effect.promise(() => isolated.json())).toEqual({ signedIn: false });

      const deckRes = yield* Effect.promise(() =>
        handler(
          new Request("http://127.0.0.1/api/galaxy/account/sign-in", {
            method: "POST",
            headers,
            body: JSON.stringify({
              deviceKey: "steam-deck",
              siteUrl: "https://studio.test:8443",
              email: "pilot@example.test",
              password: "correct-horse-battery",
              deviceName: "Steam Deck",
            }),
          }),
        ),
      );
      expect(deckRes.status).toBe(200);
      const deckBody = (yield* Effect.promise(() => deckRes.json())) as Record<string, unknown>;
      expect((deckBody.account as Record<string, unknown>).name).toBe("pilot@example.test");

      // Simulate removing Steam Deck on the website.
      const deckRemote = devices.find((d) => d.name === "Steam Deck");
      expect(deckRemote).toBeDefined();
      deckRemote!.revoked = true;

      // Steam Deck now asks to sign in again.
      const deckCheck = yield* Effect.promise(() =>
        handler(
          new Request("http://127.0.0.1/api/galaxy/account?deviceKey=steam-deck", {
            headers: { authorization: `Bearer ${bearer}` },
          }),
        ),
      );
      expect(deckCheck.status).toBe(200);
      const deckCheckBody = (yield* Effect.promise(() => deckCheck.json())) as Record<
        string,
        unknown
      >;
      expect(deckCheckBody.signedIn).toBe(false);
      expect(deckCheckBody.reason).toBe("device_removed");

      // Desktop PC stays signed in with the same account name.
      const desktopCheck = yield* Effect.promise(() =>
        handler(
          new Request("http://127.0.0.1/api/galaxy/account?deviceKey=desktop-pc", {
            headers: { authorization: `Bearer ${bearer}` },
          }),
        ),
      );
      expect(desktopCheck.status).toBe(200);
      const desktopCheckBody = (yield* Effect.promise(() => desktopCheck.json())) as Record<
        string,
        unknown
      >;
      expect(desktopCheckBody.signedIn).toBe(true);
      expect(desktopCheckBody).not.toHaveProperty("workspaceUrl");
      expect((desktopCheckBody.account as Record<string, unknown>).name).toBe("pilot@example.test");

      // Sign out on Desktop PC.
      const signOutRes = yield* Effect.promise(() =>
        handler(
          new Request("http://127.0.0.1/api/galaxy/account/sign-out", {
            method: "POST",
            headers,
            body: JSON.stringify({ deviceKey: "desktop-pc" }),
          }),
        ),
      );
      expect(signOutRes.status).toBe(200);
      const afterSignOut = (yield* Effect.promise(() => signOutRes.json())) as Record<
        string,
        unknown
      >;
      expect(afterSignOut.signedIn).toBe(false);
      expect(devices.find((d) => d.name === "Desktop PC")?.revoked).toBe(true);
    }),
  );
});
