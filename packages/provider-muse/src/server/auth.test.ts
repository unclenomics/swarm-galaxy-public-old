import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderAuthState } from "@t3tools/contracts/providerSetup";
import { writeFakeCli } from "@t3tools/provider-testing/fakeCli";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { makeMuseAuth, museSignInPage } from "./auth.ts";

const page = "https://auth.meta.com/oauth/device/?code=ABCD-1234";
const login = (link: string, after: string) => `
if (process.argv[2] === "logout") process.exit(0);
if (process.argv[2] !== "login") process.exit(9);
console.log("Open this page to sign in:");
console.log("  ${link}");
console.log("confirm this code matches:");
console.log("  ABCD-1234");
${after}`;

const makeHarness = Effect.fn("MuseAuth.test.makeHarness")(function* (source: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "muse-auth-test-" });
  let changed = 0;
  const controller = yield* makeMuseAuth({
    instanceId: ProviderInstanceId.make("muse"),
    binaryPath: writeFakeCli({ directory, name: "muse", source }),
    environment: process.env,
    onChanged: Effect.sync(() => {
      changed += 1;
    }),
  });
  const phase = (phase: ProviderAuthState["phase"]) =>
    controller.subscribe("owner").pipe(
      Stream.filter((state) => state.phase === phase),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );
  return { controller, phase, changed: () => changed };
});

const provide = Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer));

it("reads only Meta's own device page", () => {
  assert.deepEqual(museSignInPage(`  ${page}`), { url: page, userCode: "ABCD-1234" });
  assert.isUndefined(museSignInPage("https://example.com/oauth/device/?code=ABCD-1234"));
  assert.isUndefined(museSignInPage("https://auth.meta.com/oauth/device/"));
});

it.live("shows the page with its code, then finishes when Muse Code does", () =>
  Effect.gen(function* () {
    const h = yield* makeHarness(login(page, "setTimeout(() => process.exit(0), 1500);"));
    yield* h.controller.start("owner");
    const waiting = yield* h.phase("waiting");
    assert.deepEqual(waiting.interaction, {
      type: "deviceCode",
      id: "deviceCode",
      url: page,
      userCode: "ABCD-1234",
    });
    yield* h.phase("succeeded");
    assert.strictEqual(h.changed(), 1);
    const signedOut = yield* h.controller.logout(Effect.void);
    assert.strictEqual(signedOut.message, "Signed out of Muse Code.");
    assert.strictEqual(h.changed(), 2);
  }).pipe(Effect.scoped, provide),
);

it.live("never shows a page of another site, and says when the sign-in failed", () =>
  Effect.gen(function* () {
    const other = yield* makeHarness(login("https://example.com/?code=ABCD-1234", ""));
    yield* other.controller.start("owner");
    const refused = yield* other.phase("failed");
    assert.strictEqual(refused.message, "Muse Code stopped before it showed a sign-in page.");
    assert.notInclude(JSON.stringify(refused), "example.com");
    const declined = yield* makeHarness(login(page, "setTimeout(() => process.exit(1), 300);"));
    yield* declined.controller.start("owner");
    const failed = yield* declined.phase("failed");
    assert.strictEqual(failed.message, "Muse Code could not finish sign-in. Start again.");
    assert.strictEqual(declined.changed(), 0);
  }).pipe(Effect.scoped, provide),
);
