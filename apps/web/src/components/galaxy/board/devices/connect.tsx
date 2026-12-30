import { useEffect, useState, type ReactNode } from "react";
import {
  initialDevices,
  normalizeDeviceState,
  type Control,
  type DeckHttpTransport,
  type DevicePort,
  type DeviceState,
} from "../../../../../../../packages/contracts/src/galaxy/board/devices/index";
import { DevicesConnection } from "./panel";

export interface HttpDevicePortOptions {
  readonly pollActiveMs?: number | undefined;
  readonly pollIdleMs?: number | undefined;
  readonly autoStart?: boolean | undefined;
}

export interface ManagedDevicePort extends DevicePort {
  start(): void;
  stop(): void;
  refresh(): Promise<void>;
  dispose(): void;
}

function decodePngBytes(body: unknown): Uint8Array | null {
  if (body instanceof Uint8Array) return body;
  if (Array.isArray(body)) return Uint8Array.from(body);
  if (typeof body === "string" && body.length > 0) {
    const binary = atob(body);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  return null;
}

function readErrorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object" && "error" in body && typeof body.error === "string") {
    return body.error;
  }
  return fallback;
}

const transportIds = new WeakMap<DeckHttpTransport, number>();
let nextTransportId = 0;

function getTransportId(transport: DeckHttpTransport): number {
  let id = transportIds.get(transport);
  if (id === undefined) {
    nextTransportId += 1;
    id = nextTransportId;
    transportIds.set(transport, id);
  }
  return id;
}

export function createHttpDevicePort(
  transport: DeckHttpTransport,
  options?: HttpDevicePortOptions,
): ManagedDevicePort {
  const pollActiveMs = options?.pollActiveMs ?? 1200;
  const pollIdleMs = options?.pollIdleMs ?? 4000;
  let current: DeviceState = initialDevices();
  let unavailableError = "";
  let shotUrlValue: string | null = null;
  let loadedShotAt: number | null = null;
  let requestCounter = 0;
  let statusEpoch = 0;
  let statusSeq = 0;
  let appliedStatusSeq = 0;
  let shotEpoch = 0;
  let shotSeq = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  const listeners = new Set<() => void>();

  function emit() {
    for (const listener of listeners) listener();
  }

  function revokeShotUrl() {
    if (shotUrlValue && shotUrlValue.startsWith("blob:")) {
      URL.revokeObjectURL(shotUrlValue);
    }
    shotUrlValue = null;
    loadedShotAt = null;
  }

  async function syncShot(captureAt: number | null) {
    if (!running) return;
    if (captureAt === null) {
      shotSeq += 1;
      if (shotUrlValue !== null) {
        revokeShotUrl();
        emit();
      }
      return;
    }
    if (captureAt === loadedShotAt && shotUrlValue !== null) return;
    const epoch = shotEpoch;
    const seq = ++shotSeq;
    try {
      const response = await transport.request("GET", "/api/deck/shot?at=" + captureAt);
      // Discard stale or post-stop image responses so older shots never overwrite newer captures.
      if (!running || epoch !== shotEpoch || seq !== shotSeq || current.capture !== captureAt) {
        return;
      }
      if (response.status === 200 && response.contentType === "image/png") {
        const bytes = decodePngBytes(response.body);
        if (bytes && bytes.length > 8) {
          revokeShotUrl();
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          shotUrlValue = URL.createObjectURL(new Blob([copy], { type: "image/png" }));
          loadedShotAt = captureAt;
          emit();
        }
      } else if (response.status === 404 && shotUrlValue !== null) {
        revokeShotUrl();
        emit();
      }
    } catch {
      // Screenshot load errors do not overwrite primary host availability state.
    }
  }

  function applyState(nextRaw: Partial<DeviceState>, seq: number) {
    appliedStatusSeq = seq;
    current = normalizeDeviceState(nextRaw);
    unavailableError = "";
    emit();
    void syncShot(current.capture);
  }

  async function refresh() {
    if (!running) return;
    const epoch = statusEpoch;
    const seq = ++statusSeq;
    try {
      const response = await transport.request("GET", "/api/deck/status?pane=1");
      if (!running || epoch !== statusEpoch || seq < appliedStatusSeq) return;
      if (response.status === 200 && response.body && typeof response.body === "object") {
        applyState(response.body as Partial<DeviceState>, seq);
        return;
      }
      appliedStatusSeq = seq;
      if (response.status >= 500) {
        unavailableError = "Device unavailable";
        emit();
        return;
      }
      unavailableError = readErrorMessage(response.body, "Device unavailable");
      emit();
    } catch {
      if (!running || epoch !== statusEpoch || seq < appliedStatusSeq) return;
      appliedStatusSeq = seq;
      unavailableError = "Device unavailable";
      emit();
    }
  }

  function clearTimer() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function scheduleNext() {
    clearTimer();
    if (!running) return;
    if (typeof document !== "undefined" && document.hidden) return;
    const active = current.filming || current.dictating || current.activeJob;
    const delay = active ? pollActiveMs : pollIdleMs;
    timer = setTimeout(() => {
      void refresh().finally(() => {
        scheduleNext();
      });
    }, delay);
  }

  function handleVisibility() {
    if (typeof document === "undefined") return;
    if (document.hidden) {
      clearTimer();
    } else if (running) {
      void refresh().finally(() => {
        scheduleNext();
      });
    }
  }

  function start() {
    if (running) return;
    running = true;
    statusEpoch += 1;
    shotEpoch += 1;
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibility);
    }
    if (typeof document === "undefined" || !document.hidden) {
      void refresh().finally(() => {
        scheduleNext();
      });
    }
  }

  function stop() {
    running = false;
    statusEpoch += 1;
    shotEpoch += 1;
    clearTimer();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", handleVisibility);
    }
    revokeShotUrl();
  }

  function dispose() {
    stop();
    listeners.clear();
  }

  if (options?.autoStart) {
    start();
  }

  return {
    read: () => current,
    shotUrl: () => shotUrlValue,
    unavailable: () => unavailableError,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async send(action: Control, revision: number) {
      const epoch = statusEpoch;
      requestCounter += 1;
      const requestId = "deck-" + Date.now() + "-" + requestCounter;
      let response;
      try {
        response = await transport.request("POST", "/api/deck/control", {
          action,
          revision,
          requestId,
        });
      } catch {
        if (running && epoch === statusEpoch) {
          unavailableError = "Device unavailable";
          emit();
        }
        throw new Error("Device unavailable");
      }
      if (!running || epoch !== statusEpoch) return;
      if (response.status === 200 && response.body && typeof response.body === "object") {
        if (
          "state" in response.body &&
          response.body.state &&
          typeof response.body.state === "object"
        ) {
          const seq = ++statusSeq;
          applyState(response.body.state as Partial<DeviceState>, seq);
          scheduleNext();
        } else {
          unavailableError = "";
          emit();
        }
        return;
      }
      const message = readErrorMessage(response.body, "Device unavailable");
      if (response.status === 409 || /Device state changed/i.test(message)) {
        // Re-read device status exactly once after a stale-revision conflict.
        await refresh();
        throw new Error(message);
      }
      if (response.status >= 500) {
        unavailableError = "Device unavailable";
        emit();
        throw new Error("Device unavailable");
      }
      throw new Error(message);
    },
    start,
    stop,
    refresh,
    dispose,
  };
}

export interface DevicesProviderProps {
  readonly connected?: boolean;
  readonly transport?: DeckHttpTransport | null;
  readonly pollActiveMs?: number;
  readonly pollIdleMs?: number;
  readonly children: ReactNode;
}

function ConnectedDevices({
  transport,
  pollActiveMs,
  pollIdleMs,
  children,
}: {
  readonly transport: DeckHttpTransport;
  readonly pollActiveMs?: number | undefined;
  readonly pollIdleMs?: number | undefined;
  readonly children: ReactNode;
}) {
  const [port] = useState(() => createHttpDevicePort(transport, { pollActiveMs, pollIdleMs }));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Own reversible HTTP polling lifecycle across Strict Mode replays and transport swaps.
  useEffect(() => {
    port.start();
    return () => {
      port.stop();
    };
  }, [port]);

  return <DevicesConnection.Provider value={port}>{children}</DevicesConnection.Provider>;
}

export function DevicesProvider({
  connected,
  transport,
  pollActiveMs,
  pollIdleMs,
  children,
}: DevicesProviderProps) {
  const activeTransport = connected === false ? null : (transport ?? null);
  if (!activeTransport) {
    return <DevicesConnection.Provider value={null}>{children}</DevicesConnection.Provider>;
  }
  const key = `${getTransportId(activeTransport)}:${pollActiveMs ?? ""}:${pollIdleMs ?? ""}`;
  return (
    <ConnectedDevices
      key={key}
      transport={activeTransport}
      pollActiveMs={pollActiveMs}
      pollIdleMs={pollIdleMs}
    >
      {children}
    </ConnectedDevices>
  );
}

export default DevicesProvider;
