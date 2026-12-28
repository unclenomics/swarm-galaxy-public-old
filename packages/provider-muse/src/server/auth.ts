import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ProviderAuthMethod, ProviderSetupError } from "@t3tools/contracts/providerSetup";
import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import * as ProviderAuthFlow from "@t3tools/provider-core/server/providerAuthFlow";
import { isProviderSignInPage } from "@t3tools/shared/providerSignInPages";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const META_ACCOUNT: ProviderAuthMethod = {
  id: "meta",
  name: "Meta account",
  description: null,
  type: "agent",
};

/** The page `muse login` prints. It holds the code already, so the user only approves it. */
export function museSignInPage(line: string) {
  const url = line.trim();
  if (!isProviderSignInPage("muse", url)) return undefined;
  const codes = new URL(url).searchParams.getAll("code");
  return codes.length === 1 && /^[\w-]{4,64}$/u.test(codes[0]!)
    ? { url, userCode: codes[0]! }
    : undefined;
}

/**
 * Sign-in for the login Muse Code keeps itself. Each flow runs `muse login`, which saves it, so
 * T3 Code never sees a Meta token.
 */
export const makeMuseAuth = Effect.fn("makeMuseAuth")(function* (options: {
  readonly instanceId: ProviderInstanceId;
  readonly binaryPath: string;
  readonly environment: NodeJS.ProcessEnv;
  /** Refreshes the provider status, which asks Muse whether it is signed in. */
  readonly onChanged: Effect.Effect<void>;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const failure = (operation: string, detail: string, cause?: unknown) =>
    new ProviderSetupError({
      instanceId: options.instanceId,
      operation,
      detail,
      ...(cause === undefined ? {} : { cause }),
    });
  const run = Effect.fnUntraced(function* (operation: string, command: "login" | "logout") {
    // BROWSER=true reads as "no browser": the user approves where they are, not on this computer.
    const env = { ...options.environment, BROWSER: "true" };
    return yield* resolveSpawnCommand(options.binaryPath, [command], { env }).pipe(
      Effect.flatMap((resolved) =>
        spawner.spawn(
          ChildProcess.make(resolved.command, resolved.args, {
            env,
            extendEnv: false,
            shell: resolved.shell,
            stdin: "ignore",
            forceKillAfter: "3 seconds",
          }),
        ),
      ),
      Effect.mapError((cause) =>
        failure(operation, "Could not start Muse Code. Try again.", cause),
      ),
    );
  });

  const authenticate = Effect.fn("MuseAuth.authenticate")(function* (
    _methodId: string,
    context: ProviderAuthFlow.ProviderAuthFlowContext,
  ) {
    const child = yield* run("start", "login");
    const page = yield* Deferred.make<{ readonly url: string; readonly userCode: string }>();
    yield* Stream.merge(child.stdout, child.stderr).pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach((line) => {
        const found = museSignInPage(line);
        return found === undefined
          ? Effect.void
          : Deferred.succeed(page, found).pipe(Effect.asVoid);
      }),
      Effect.ignore,
      Effect.forkScoped,
    );
    const exited = yield* child.exitCode.pipe(
      Effect.map(Number),
      Effect.mapError((cause) =>
        failure("start", "Muse Code stopped before sign-in finished. Start again.", cause),
      ),
      Effect.forkScoped,
    );
    const found = yield* Effect.raceFirst(
      Deferred.await(page),
      Fiber.join(exited).pipe(
        Effect.andThen(
          Effect.fail(failure("start", "Muse Code stopped before it showed a sign-in page.")),
        ),
      ),
    );
    yield* context.setInteraction({ type: "deviceCode", id: "deviceCode", ...found });
    if ((yield* Fiber.join(exited)) !== 0)
      return yield* failure("start", "Muse Code could not finish sign-in. Start again.");
    yield* context.verifying;
    yield* options.onChanged;
  });

  const logout = Effect.scoped(
    Effect.gen(function* () {
      const child = yield* run("logout", "logout");
      const [, exitCode] = yield* Effect.all(
        [collectUint8StreamText({ stream: child.all, maxBytes: 64 * 1024 }), child.exitCode],
        { concurrency: "unbounded" },
      ).pipe(
        Effect.mapError((cause) =>
          failure("logout", "Muse Code could not sign out. Try again.", cause),
        ),
      );
      if (Number(exitCode) !== 0)
        return yield* failure("logout", "Muse Code could not sign out. Try again.");
    }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: "30 seconds",
      orElse: () => Effect.fail(failure("logout", "Muse Code did not finish signing out in time.")),
    }),
    Effect.andThen(options.onChanged),
    Effect.as("Signed out of Muse Code."),
  );

  return yield* ProviderAuthFlow.make({
    instanceId: options.instanceId,
    // Muse keeps one login per user on a computer.
    credentialBinding: { owner: "provider", key: "muse-login" },
    methods: Effect.succeed([META_ACCOUNT]),
    authenticate,
    logout,
  });
});
