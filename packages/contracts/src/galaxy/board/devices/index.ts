export const controls = [
  "drive-queue",
  "find",
  "wake",
  "film",
  "qa",
  "shot",
  "pull",
  "suspend",
  "dock",
  "minimize",
  "dictation",
  "mascot",
  "phone",
] as const;

export type Control = (typeof controls)[number];

// Deferred per GE-10148: awaiting Brendan's home decision before any wiring.
export const deferredLegacyControls = [
  "drive-input",
  "linux-build",
  "sv2d-server",
  "sv2d-login",
] as const;

export type DeferredLegacyControl = (typeof deferredLegacyControls)[number];

export interface PendingDeckShapeDelta {
  readonly route: string;
  readonly status: "pending-decision";
  readonly legacyShape: string;
  readonly newShape: string;
  readonly note: string;
}

// Documented old-vs-new Deck HTTP shape deltas; all remain pending decisions, not approved.
export const pendingDeckShapeDeltas: readonly PendingDeckShapeDelta[] = [
  {
    route: "GET /api/deck/status",
    status: "pending-decision",
    legacyShape:
      "{ ok, online, worker_link: boolean, minimize: { on, since, cap, workers, playing }, heartbeat: object, age_s, shot: { available, at, age_s, bytes, width, height, url, error, capturing }, job, threads, ... }",
    newShape:
      "default: { ok, online, suspended, revision, minimize, shot: DeviceShotMeta }; ?pane=1: full DeviceState + ok",
    note: "pane=1 and shot=1 were query flags. Opening the pane could queue updates. Reads are now inert and omit worker_link and heartbeat. Default minimize is a boolean.",
  },
  {
    route: "GET /api/deck/drive",
    status: "pending-decision",
    legacyShape:
      "{ state: 'idle', pending: 0, message } or { state: 'queued', pending: 1, who, build_id, message }",
    newShape: "{ ok, state: 'idle' | 'queued', pending, queued, message }",
    note: "Both states add ok and queued. Queued responses omit who and build_id.",
  },
  {
    route: "GET /api/deck/pull",
    status: "pending-decision",
    legacyShape: "{ ok, heartbeat: object, worker_link: boolean, online, ... }",
    newShape:
      "404 { ok: false, available: false, error } before capture; 200 { ok, available, at, lastPullAt, width, height, url, fixture } read-only",
    note: "GET previously refreshed the heartbeat. It now returns cached snapshot metadata only.",
  },
  {
    route: "POST /api/deck/control",
    status: "pending-decision",
    legacyShape:
      "{ action: 'minimize', on: true } -> { ok: true, minimize: { on, since, cap, workers, playing } }",
    newShape:
      "{ action, revision, requestId }; minimize toggles state; returns { ok, event, state? }; 4 legacy actions deferred (400)",
    note: "Minimize now toggles instead of setting on explicitly. drive-input, linux-build, sv2d-server and sv2d-login remain deferred.",
  },
];

export const audioOutputs = ["speakers", "wired", "bluetooth"] as const;
export type AudioOutput = (typeof audioOutputs)[number];

export interface BoardDeviceCommand {
  readonly feature: "devices";
  readonly operation: Control;
  readonly requestId: string;
  readonly input: { readonly revision: number };
}

export interface DeviceShotMeta {
  readonly available: boolean;
  readonly at: number | null;
  readonly width: number;
  readonly height: number;
  readonly url: string | null;
}

export interface DeviceState {
  revision: number;
  online: boolean;
  suspended: boolean;
  docked: boolean;
  minimized: boolean;
  dictating: boolean;
  mascot: boolean;
  phone: boolean;
  filming: boolean;
  activeJob: boolean;
  queue: number;
  queuedJobs: readonly string[];
  capture: number | null;
  lastPullAt: number | null;
  shot: DeviceShotMeta;
  message: string;
}

export interface DevicePort {
  read(): DeviceState;
  subscribe(listener: () => void): () => void;
  send(action: Control, revision: number): Promise<void>;
  readonly shotUrl?: () => string | null;
  readonly unavailable?: () => string;
}

export interface DeckHttpResponse {
  readonly status: number;
  readonly contentType: "application/json" | "image/png";
  readonly body: unknown | Uint8Array;
}

export interface DeckHttpTransport {
  request(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    headers?: Readonly<Record<string, string>>,
  ): Promise<DeckHttpResponse>;
}

export interface DeckRouteSession {
  readonly authority: boolean;
  readonly paired: boolean;
  readonly actor: string;
  readonly grants: ReadonlySet<string>;
}

export interface DeckBackendResult {
  readonly ok: boolean;
  readonly online: boolean;
  readonly queued?: boolean;
  readonly message: string;
  readonly captureAt?: number;
  readonly png?: Uint8Array;
}

export interface DeckBackend {
  isOnline(): boolean;
  getSnapshotPng(at: number | null): Uint8Array | null;
  find(): Promise<DeckBackendResult>;
  wake(): Promise<DeckBackendResult>;
  film(enable: boolean): Promise<DeckBackendResult>;
  qa(docked: boolean): Promise<DeckBackendResult>;
  shot(now: number): Promise<DeckBackendResult>;
  pull(captureAt: number | null): Promise<DeckBackendResult>;
  minimize(minimized: boolean): Promise<DeckBackendResult>;
  driveQueue(queueCount: number): Promise<DeckBackendResult>;
}

export interface DeckRouteRequest {
  readonly method: string;
  readonly path: string;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string | undefined>> | undefined;
  readonly allowedOrigin?: string | undefined;
}

export interface DeckRouteContext {
  readonly db: unknown;
  readonly session: DeckRouteSession;
  readonly write: (session: DeckRouteSession, command: BoardDeviceCommand) => number;
  readonly backend?: DeckBackend | undefined;
}

export interface DeckRouteDefinition {
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly handle: (context: DeckRouteContext, request: DeckRouteRequest) => DeckHttpResponse;
}

export function makeShotMeta(at: number | null): DeviceShotMeta {
  return at === null
    ? { available: false, at: null, width: 1280, height: 800, url: null }
    : { available: true, at, width: 1280, height: 800, url: "/api/deck/shot?at=" + at };
}

export function initialDevices(): DeviceState {
  return {
    revision: 0,
    online: true,
    suspended: false,
    docked: false,
    minimized: false,
    dictating: false,
    mascot: true,
    phone: false,
    filming: false,
    activeJob: false,
    queue: 0,
    queuedJobs: [],
    capture: null,
    lastPullAt: null,
    shot: makeShotMeta(null),
    message: "Ready",
  };
}

export function normalizeDeviceState(raw: Partial<DeviceState> | null | undefined): DeviceState {
  const base = initialDevices();
  if (!raw || typeof raw !== "object") return base;
  const capture = typeof raw.capture === "number" ? raw.capture : null;
  const filming = Boolean(raw.filming);
  const dictating = Boolean(raw.dictating);
  const suspended = Boolean(raw.suspended);
  const queuedJobs = Array.isArray(raw.queuedJobs)
    ? raw.queuedJobs.filter((item): item is string => typeof item === "string")
    : [];
  return {
    revision: typeof raw.revision === "number" ? raw.revision : base.revision,
    online: typeof raw.online === "boolean" ? raw.online : !suspended,
    suspended,
    docked: Boolean(raw.docked),
    minimized: Boolean(raw.minimized),
    dictating,
    mascot: typeof raw.mascot === "boolean" ? raw.mascot : base.mascot,
    phone: Boolean(raw.phone),
    filming,
    activeJob: typeof raw.activeJob === "boolean" ? raw.activeJob : filming || dictating,
    queue: typeof raw.queue === "number" ? raw.queue : base.queue,
    queuedJobs,
    capture,
    lastPullAt: typeof raw.lastPullAt === "number" ? raw.lastPullAt : null,
    shot:
      raw.shot && typeof raw.shot === "object" && typeof raw.shot.available === "boolean"
        ? {
            available: raw.shot.available,
            at: typeof raw.shot.at === "number" ? raw.shot.at : capture,
            width: typeof raw.shot.width === "number" ? raw.shot.width : 1280,
            height: typeof raw.shot.height === "number" ? raw.shot.height : 800,
            url: typeof raw.shot.url === "string" ? raw.shot.url : makeShotMeta(capture).url,
          }
        : makeShotMeta(capture),
    message: typeof raw.message === "string" ? raw.message : base.message,
  };
}

export function parseControl(value: unknown): Control {
  const action = controls.find((key) => key === value);
  if (!action) throw new Error("Unknown device control");
  return action;
}

export function transition(
  state: DeviceState,
  action: Control,
  revision: number,
  now: number,
): DeviceState {
  if (revision !== state.revision) throw new Error("Device state changed. Try again.");
  if (state.suspended && action !== "wake" && action !== "find")
    throw new Error("Wake the Deck first.");
  const next: DeviceState = {
    ...state,
    revision: revision + 1,
    queuedJobs: [...state.queuedJobs],
    shot: { ...state.shot },
  };
  switch (action) {
    case "suspend":
      next.suspended = true;
      next.online = false;
      next.dictating = false;
      next.filming = false;
      next.activeJob = false;
      next.message = "Deck suspended";
      break;
    case "wake":
      next.suspended = false;
      next.minimized = false;
      next.online = true;
      next.message = "Deck awake";
      break;
    case "drive-queue":
      next.queue++;
      next.message = "Drive queued";
      break;
    case "find":
      next.message = "Locator ping sent";
      break;
    case "film":
      next.filming = !state.filming;
      next.activeJob = next.filming || next.dictating;
      next.message = next.filming ? "Recording started" : "Recording stopped";
      break;
    case "qa":
      next.message = state.docked ? "Docked · display connected" : "Handheld · display connected";
      break;
    case "shot":
      next.capture = now;
      next.shot = makeShotMeta(now);
      next.message = "Snapshot saved";
      break;
    case "pull":
      if (state.capture === null) throw new Error("Take a snapshot first.");
      next.lastPullAt = now;
      next.message = "Snapshot retrieved";
      break;
    case "dock":
      next.docked = !state.docked;
      next.message = next.docked ? "Dock connected" : "Handheld";
      break;
    case "minimize":
      next.minimized = !state.minimized;
      next.message = next.minimized ? "Deck minimized" : "Deck restored";
      break;
    case "dictation":
      next.dictating = !state.dictating;
      next.activeJob = next.filming || next.dictating;
      next.message = next.dictating
        ? "Listening to sample speech"
        : "Sample transcript · Open my playlist";
      break;
    case "mascot":
    case "phone":
      next[action] = !state[action];
      next.message =
        action === "phone"
          ? next.phone
            ? "Phone connected"
            : "Phone disconnected"
          : next.mascot
            ? "Mascot visible"
            : "Mascot hidden";
      break;
  }
  return next;
}
