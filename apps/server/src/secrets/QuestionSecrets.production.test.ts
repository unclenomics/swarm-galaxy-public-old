// The server looks its secret store up where it can do without one, so leaving it out of the
// production runtime would still compile. These run the layer the server starts.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CommandId, EventId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as AskingAgent from "../../testkit/AskingAgent.ts";
import { deepText, makeRecorder } from "../../testkit/recordedText.ts";
import * as AssetSigner from "../assets/AssetSigner.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as CloudManagedEndpointRuntime from "../cloud/ManagedEndpointRuntime.ts";
import * as ServerConfig from "../config.ts";
import * as DeviceService from "../device/DeviceService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as PendingSettleScripts from "../orchestration-v2/PendingSettleScripts.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as ThreadMessageIntake from "../orchestration-v2/ThreadMessageIntake.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as PortScanner from "../preview/PortScanner.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "../project/T3ProjectFileLoader.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as NativeTelemetryClient from "../resourceTelemetry/NativeTelemetryClient.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlBuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import * as ServerSourceControlHost from "../sourceControl/ServerSourceControlHost.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as SourceControlRepositoryService from "../sourceControl/SourceControlRepositoryService.ts";
import * as AnalyticsService from "../telemetry/AnalyticsService.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as VcsProjectConfig from "../vcs/VcsProjectConfig.ts";
import * as VcsStatusBroadcaster from "../vcs/VcsStatusBroadcaster.ts";
import * as WorkflowForge from "../workflows/WorkflowForge.ts";
import * as LayoutCommandApprovals from "../workspace/LayoutCommandApprovals.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import * as TaskFolderStore from "../workspace/TaskFolderStore.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as SecretRequests from "./SecretRequests.ts";

const {
  askedItemId: turnItemId,
  askedRequestId: requestId,
  askingProjectId: projectId,
  askingThreadId: threadId,
  PRACTICE_KEY,
} = AskingAgent;
const driverKind = ProviderDriverKind.make("codex");

const layerOfflineHttpClient = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 404 }))),
  ),
);

const layerProviderInstance = (orchestrationAdapter: ProviderInstance["orchestrationAdapter"]) => {
  const instance: ProviderInstance = {
    instanceId: AskingAgent.askingModelSelection.instanceId,
    driverKind,
    continuationIdentity: { driverKind, continuationKey: "codex:test" },
    displayName: "Codex test",
    enabled: true,
    snapshot: { getSnapshot: Effect.succeed({}) } as unknown as ProviderInstance["snapshot"],
    orchestrationAdapter,
    textGeneration: {} as ProviderInstance["textGeneration"],
  };
  return Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
    getInstance: (instanceId) =>
      Effect.succeed(instanceId === instance.instanceId ? instance : undefined),
    listInstances: Effect.succeed([instance]),
    listUnavailable: Effect.succeed([]),
    streamChanges: Stream.empty,
    subscribeChanges: Effect.never,
  });
};

/** The production runtime over a real secret store, with an agent that asks and no network. */
const layerServer = (adapter: ProviderInstance["orchestrationAdapter"]) => {
  const layerRoot = Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    layerOfflineHttpClient,
    FeatureFlags.layer,
    ManagedPolicy.layerTest(),
    ServerSettings.layerTest(),
    ModelManifest.layerTest,
    ProviderRegistry.layerEmpty,
    layerProviderInstance(adapter),
    ProviderInstallationGate.layer,
    ThreadViewers.layer,
    MilestoneHub.layer,
    WorktreeSetupTracker.layer,
    PortScanner.layerTest,
    McpProviderSessions.layer,
    McpSessionRegistryTestkit.layer,
    NativeTelemetryClient.layerTest(),
    Layer.succeed(WorkflowForge.WorkflowForge, WorkflowForge.unavailable),
    // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the real one starts a tunnel, which no answer uses
    Layer.mock(CloudManagedEndpointRuntime.CloudManagedEndpointRuntime)({
      readinessChanged: Stream.empty,
      recoveryRequests: Stream.empty,
      tunnelConnected: Stream.empty,
      tunnelWanted: Stream.empty,
    }),
    // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the real one watches a repository, which no answer uses
    Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({ streamBranchChanges: Stream.empty }),
  );
  const layerBase = Layer.mergeAll(
    ProcessRunner.layer,
    SqlitePersistence.layerMemory,
    SecretResolver.layer({ drivers: [], secretProviders: Effect.succeed({}) }),
    ServerConfig.layerTest(process.cwd(), { prefix: "t3-private-answer-" }),
  ).pipe(Layer.provideMerge(layerRoot));
  const layerSecrets = Layer.mergeAll(
    ServerSecretStore.layer,
    VcsProcess.layer,
    WorkspacePaths.layer,
    T3ProjectFileLoader.layer,
  ).pipe(Layer.provideMerge(layerBase));
  const layerStores = Layer.mergeAll(
    ServerEnvironment.layer,
    AssetSigner.layer,
    AnalyticsService.layer,
    DocumentText.layer,
    ProjectStore.layer,
    ProjectionStore.layer,
    PendingSettleScripts.layer,
    PreviewManager.layer,
    VcsProjectConfig.layer,
    TaskFolderStore.layer,
    LayoutCommandApprovals.layer,
    SourceControlRateLimit.layer,
    ProjectFaviconResolver.layer,
    RepositoryIdentityResolver.layer,
  ).pipe(Layer.provideMerge(layerSecrets));
  const layerVcs = Layer.mergeAll(
    GitVcsDriver.layer,
    VcsDriverRegistry.layer,
    Layer.effect(DeviceService.DeviceService, DeviceService.makeWithHosts(new Map())),
    Layer.effect(
      TerminalManager.TerminalManager,
      Effect.flatMap(ServerConfig.ServerConfig, (config) =>
        TerminalManager.makeWithOptions({
          logsDir: config.terminalLogsDir,
          ptyAdapter: { spawn: () => Effect.die("unused pty") },
        }),
      ),
    ),
  ).pipe(Layer.provideMerge(layerStores));
  const layerSourceControl = Layer.mergeAll(
    SourceControlProviderRegistry.layer,
    ProjectEnrichmentService.layer,
  ).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        SourceControlBuiltInDrivers.layer,
        ServerSourceControlHost.layer,
        CheckpointStore.layer,
        WorkspaceFolders.layer,
      ).pipe(Layer.provideMerge(layerVcs)),
    ),
  );
  const layerProjects = Layer.mergeAll(
    ProjectCloneTracker.layer,
    RuntimeLayer.layerProjectSetupScriptRunner,
  ).pipe(
    Layer.provideMerge(
      Layer.mergeAll(SourceControlRepositoryService.layer, TextGeneration.layer).pipe(
        Layer.provideMerge(layerSourceControl),
      ),
    ),
  );
  const layerGit = TaskFolders.layer.pipe(
    Layer.provideMerge(GitWorkflowService.layerGitOnly),
    Layer.provideMerge(RuntimeLayer.layerProjectService.pipe(Layer.provideMerge(layerProjects))),
  );
  // The agent's question is written to the server's own event log.
  return Layer.merge(RuntimeLayer.layerProduction, RuntimeLayer.layerEventSink).pipe(
    Layer.provideMerge(layerGit),
  );
};

const withServer = <A, E, R>(
  body: (input: {
    readonly delivered: Queue.Dequeue<AskingAgent.DeliveredAnswer>;
    readonly settle: Effect.Effect<void>;
  }) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const { adapter, delivered, started } = yield* AskingAgent.makeAskingAgent;
    const recorder = makeRecorder();
    yield* Effect.gen(function* () {
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const settle = worker.drain().pipe(Effect.orDie, Effect.asVoid);
      const now = "2026-01-01T00:00:00.000Z";
      yield* (yield* ProjectStore.ProjectStoreV2).apply({
        sequence: 0,
        eventId: EventId.make("project"),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: now,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId,
          title: "Practice",
          workspaceRoot: process.cwd(),
          defaultModelSelection: null,
          scripts: [],
          createdAt: now,
          updatedAt: now,
        },
      });
      yield* AskingAgent.startAsking({ started, settle });
      yield* body({ delivered, settle });
    }).pipe(
      Effect.provide(Layer.provideMerge(layerServer(adapter), recorder.layer)),
      recorder.withTracer,
    );
    assert.isAbove(recorder.count().spans, 0);
    assert.isFalse(recorder.text().includes(PRACTICE_KEY), "logs or traces hold the secret");
  }).pipe(Effect.scoped);

it.live("the production server hands a private answer to the agent that asked", () =>
  withServer(({ delivered, settle }) =>
    Effect.gen(function* () {
      const secrets = yield* SecretRequests.SecretRequests;
      yield* secrets.answer({
        threadId,
        turnItemId,
        answer: { type: "question", answers: { key: PRACTICE_KEY, region: "Virginia" } },
      });
      yield* settle;
      const { answers } = yield* Queue.take(delivered);
      assert.isTrue(answers?.key === PRACTICE_KEY, "the agent got what was typed");
      assert.equal(answers?.region, "Virginia");
    }),
  ),
);

it.live("the production server takes a key an older app sends as an ordinary answer", () =>
  withServer(({ delivered, settle }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const { storedEvents } = yield* ThreadMessageIntake.dispatchCommand(
        {
          type: "runtime-request.respond",
          commandId: CommandId.make("older-app"),
          threadId,
          requestId,
          answers: { key: PRACTICE_KEY, region: "Virginia" },
        },
        { managesProviders: true },
      );
      assert.isFalse(deepText(storedEvents).includes(PRACTICE_KEY), "history holds the secret");
      yield* settle;
      const { answers } = yield* Queue.take(delivered);
      assert.isTrue(answers?.key === PRACTICE_KEY, "the agent got what was typed");
      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.isFalse(deepText(projection).includes(PRACTICE_KEY), "the chat holds the secret");
    }),
  ),
);
