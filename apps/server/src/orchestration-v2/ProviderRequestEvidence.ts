// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- the adapter observer is synchronous and hashes text before it can leave the process.
import * as NodeCrypto from "node:crypto";

import {
  ProviderRequestEvidenceV1,
  ProviderRequestReportedEvent,
} from "@t3tools/contracts/environmentHttp";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import type { ProviderAdapterRequestEvidence } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";

type Evidence = typeof ProviderRequestEvidenceV1.Type;
type Identity = Pick<
  Evidence,
  | "environmentId"
  | "projectId"
  | "threadId"
  | "runId"
  | "attemptId"
  | "turnOrdinal"
  | "parent"
  | "driver"
  | "mode"
>;

const MAX_RECORDS = 4096;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_OBSERVATIONS = 16;
const MAX_TEXT_BLOCKS = 64;
const MAX_RUN_RESULTS = 128;
const MAX_FINGERPRINT_BYTES = 1024 * 1024;

// A process-local key prevents offline guessing of short or sensitive text from the stored evidence.
let fingerprintKey: Buffer | undefined;
const decodeEvidence = Schema.decodeUnknownEffect(Schema.fromJsonString(ProviderRequestEvidenceV1));
const encodeEvidence = Schema.encodeEffect(Schema.fromJsonString(ProviderRequestEvidenceV1));
const isProviderEvent = Schema.is(ProviderRequestReportedEvent);

export function makeRequestEvidence(
  identity: Identity,
  key = (fingerprintKey ??= NodeCrypto.randomBytes(32)),
) {
  const captureId = NodeCrypto.randomUUID();
  const capturedAtEpochMs = Date.now();
  const observations: Array<Evidence["observations"][number]> = [];
  let observationsOmitted = 0;
  let textBlocks = 0;
  const observe = (
    operation: Parameters<ProviderAdapterRequestEvidence["observe"]>[0],
    blocks: NonNullable<Parameters<ProviderAdapterRequestEvidence["report"]>[1]>,
    attachmentCount: number,
    providerReportedSources?: Parameters<ProviderAdapterRequestEvidence["observe"]>[3],
    providerEvent?: Parameters<ProviderAdapterRequestEvidence["report"]>[0],
  ): boolean => {
    if (observations.length === MAX_OBSERVATIONS || textBlocks + blocks.length > MAX_TEXT_BLOCKS) {
      observationsOmitted++;
      return observationsOmitted === 1;
    }
    try {
      observations.push({
        operation,
        attachmentCount,
        ...(providerReportedSources === undefined ? {} : { providerReportedSources }),
        ...(providerEvent === undefined ? {} : { providerEvent }),
        text: blocks.map(({ source, text }) => {
          const utf8Bytes = Buffer.byteLength(text);
          return {
            source,
            utf8Bytes,
            references: (["AGENTS.md", "CLAUDE.md", "assignments.md"] as const).filter((name) =>
              text.includes(name),
            ),
            fingerprint:
              utf8Bytes > MAX_FINGERPRINT_BYTES
                ? null
                : NodeCrypto.createHmac("sha256", key).update(text).digest("hex"),
          };
        }),
      });
      textBlocks += blocks.length;
      return true;
    } catch {
      observationsOmitted++;
      return observationsOmitted === 1;
    }
  };
  const recordReport = (
    event: Parameters<ProviderAdapterRequestEvidence["report"]>[0],
    blocks: NonNullable<Parameters<ProviderAdapterRequestEvidence["report"]>[1]> = [],
    attachmentCount = 0,
  ) =>
    isProviderEvent(event) && observe("provider.report", blocks, attachmentCount, undefined, event);
  return {
    observe,
    recordReport,
    report: (...args: Parameters<typeof recordReport>) =>
      Effect.sync(() => {
        recordReport(...args);
      }),
    snapshot: (status: Evidence["status"]): Evidence => ({
      ...identity,
      version: 1,
      captureId,
      capturedAtEpochMs,
      status,
      coverage: observations.length === 0 ? "unavailable" : "adapter-boundary",
      downstream: "unknown",
      observations: [...observations],
      observationsOmitted,
    }),
  };
}

export const openRequestEvidence = Effect.fn("ProviderRequestEvidence.open")(
  function* (
    input: Omit<Identity, "environmentId" | "projectId" | "threadId" | "parent"> & {
      readonly thread: OrchestrationV2AppThread;
    },
  ) {
    const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
    const environment = yield* Effect.serviceOption(ServerEnvironmentIdentity);
    if (Option.isNone(sql) || Option.isNone(environment)) return undefined;
    const { thread, ...run } = input;
    const environmentId = yield* environment.value.getEnvironmentId;
    const parent = thread.delegatedFrom ?? thread.launchedFrom;
    const parentThreadId = parent?.threadId ?? thread.lineage.parentThreadId;
    const capture = makeRequestEvidence({
      ...run,
      environmentId,
      projectId: thread.projectId,
      threadId: thread.id,
      parent:
        parentThreadId === null
          ? null
          : {
              environmentId: parent?.environmentId ?? environmentId,
              threadId: parentThreadId,
            },
    });
    let status: Evidence["status"] = "pending";
    const writer = yield* Semaphore.make(1);
    const save = writer
      .withPermits(1)(
        Effect.flatMap(Clock.currentTimeMillis, (now) =>
          writeRequestEvidence(sql.value, capture.snapshot(status), now),
        ),
      )
      .pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.interrupt
            : Effect.logWarning("Provider request evidence could not be saved", {
                runId: run.runId,
                attemptId: run.attemptId,
              }),
        ),
      );
    const persist = (next: Evidence["status"]) =>
      Effect.sync(() => {
        status = next;
      }).pipe(Effect.andThen(save));
    const complete = (exit: Exit.Exit<unknown, unknown>) =>
      persist(
        Exit.isSuccess(exit)
          ? "adapter-returned"
          : Cause.hasInterrupts(exit.cause)
            ? "interrupted"
            : "failed",
      );
    const report: ProviderAdapterRequestEvidence["report"] = (...args) =>
      Effect.suspend(() => (capture.recordReport(...args) ? save : Effect.void));
    return { observe: capture.observe, report, persist, complete };
  },
  (effect, input) =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logWarning("Provider request evidence could not be initialized", {
              runId: input.runId,
              attemptId: input.attemptId,
            }).pipe(Effect.as(undefined)),
      ),
    ),
);

export const writeRequestEvidence = Effect.fn("ProviderRequestEvidence.write")(function* (
  sql: SqlClient.SqlClient,
  record: Evidence,
  now: number,
) {
  const evidence = yield* encodeEvidence(record);
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`
        INSERT INTO provider_request_evidence (thread_id, run_id, capture_id, captured_at, evidence)
        VALUES (${record.threadId}, ${record.runId}, ${record.captureId}, ${now}, ${evidence})
        ON CONFLICT (capture_id) DO UPDATE SET evidence = excluded.evidence
      `;
      yield* sql`
        DELETE FROM provider_request_evidence
        WHERE captured_at < ${now - MAX_AGE_MS}
           OR sequence <= COALESCE((
                SELECT sequence FROM provider_request_evidence
                ORDER BY sequence DESC LIMIT 1 OFFSET ${MAX_RECORDS}
              ), 0)
      `;
    }),
  );
});

export const readRequestEvidence = Effect.fn("ProviderRequestEvidence.read")(function* (
  sql: SqlClient.SqlClient,
  scope: Pick<Identity, "environmentId" | "projectId" | "threadId" | "runId">,
  now: number,
) {
  const rows = yield* sql<{ evidence: string }>`
      SELECT evidence FROM provider_request_evidence
      WHERE thread_id = ${scope.threadId} AND run_id = ${scope.runId}
        AND captured_at >= ${now - MAX_AGE_MS}
      ORDER BY sequence DESC LIMIT ${MAX_RUN_RESULTS}
    `;
  const records = yield* Effect.forEach(rows, ({ evidence }) => decodeEvidence(evidence));
  return records
    .reverse()
    .filter(
      (row) => row.environmentId === scope.environmentId && row.projectId === scope.projectId,
    );
});
