import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type ProviderAuthCompleteInput,
  type ProviderAuthInteraction,
  type ProviderAuthRespondInput,
  type ProviderAuthStartInput,
  type ProviderAuthState,
  ProviderSetupError,
} from "@t3tools/contracts/providerSetup";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { answerRpc } from "./fakeEnvironment";
import { minutesFromNow } from "./needsYouExamples";

/** The sign-ins of the connected computer. The test says what each one does next. */
export function practiceSignIns() {
  const stack = new DisposableStack();
  const starts: ProviderAuthStartInput[] = [];
  const completed: ProviderAuthCompleteInput[] = [];
  const answered: ProviderAuthRespondInput[] = [];
  const cancelled: string[] = [];
  const refs = new Map<string, SubscriptionRef.SubscriptionRef<ProviderAuthState>>();
  const refOf = (instanceId: string) => {
    let ref = refs.get(instanceId);
    if (ref === undefined) {
      ref = Effect.runSync(
        SubscriptionRef.make<ProviderAuthState>({
          instanceId: ProviderInstanceId.make(instanceId),
          phase: "idle",
          flowId: null,
          authorizationUrl: null,
          expiresAt: null,
          message: null,
          interaction: null,
        }),
      );
      refs.set(instanceId, ref);
    }
    return ref;
  };
  const set = (instanceId: string, change: Partial<ProviderAuthState>) =>
    Effect.runSync(
      SubscriptionRef.updateAndGet(refOf(instanceId), (state) => ({ ...state, ...change })),
    );
  const answer = (method: string, handler: (input: never) => unknown) =>
    stack.use(answerRpc(method, handler));
  let completeWith: Effect.Effect<void, ProviderSetupError> = Effect.void;
  answer(WS_METHODS.providerAuthSubscribe, (input: { readonly instanceId: string }) =>
    SubscriptionRef.changes(refOf(input.instanceId)),
  );
  answer(WS_METHODS.providerAuthStart, (input: ProviderAuthStartInput) =>
    Effect.sync(() => {
      starts.push(input);
      return set(input.instanceId, {
        phase: "starting",
        flowId: `flow-${starts.length}`,
        interaction: null,
        authorizationUrl: null,
        expiresAt: DateTime.formatIso(minutesFromNow(5)),
      });
    }),
  );
  answer(WS_METHODS.providerAuthComplete, (input: ProviderAuthCompleteInput) =>
    Effect.suspend(() => {
      completed.push(input);
      return completeWith.pipe(Effect.map(() => set(input.instanceId, {})));
    }),
  );
  answer(WS_METHODS.providerAuthRespond, (input: ProviderAuthRespondInput) =>
    Effect.sync(() => {
      answered.push(input);
      return set(input.instanceId, {});
    }),
  );
  answer(
    WS_METHODS.providerAuthCancel,
    (input: { readonly instanceId: string; readonly flowId: string }) =>
      Effect.sync(() => {
        cancelled.push(input.flowId);
        return set(input.instanceId, { phase: "cancelled", interaction: null });
      }),
  );
  return {
    starts,
    completed,
    answered,
    cancelled,
    set,
    refuseAnswers: () => {
      completeWith = Effect.fail(
        new ProviderSetupError({
          instanceId: ProviderInstanceId.make("codex"),
          operation: "complete",
          detail: "That code did not work.",
        }),
      );
    },
    shows: (instanceId: string, interaction: ProviderAuthInteraction) =>
      set(instanceId, { phase: "waiting", interaction }),
    [Symbol.dispose]: () => stack.dispose(),
  };
}
