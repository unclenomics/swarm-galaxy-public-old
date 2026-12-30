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
  let loadingShotAt: number | null = null;
  let requestCounter = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let disposed = false;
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
    if (disposed) return;
    if (captureAt === null) {
      if (shotUrlValue !== null) {
        revokeShotUrl();
        emit();
      }
      return;
    }
    if (captureAt === loadedShotAt || captureAt === loadingShotAt) return;
    loadingShotAt = captureAt;
    try {
      const response = await transport.request("GET", "/api/deck/shot?at=" + captureAt);
      if (disposed) return;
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
    } finally {
      if (loadingShotAt === captureAt) loadingShotAt = null;
    }
  }

  function applyState(nextRaw: Partial<DeviceState>) {
    current = normalizeDeviceState(nextRaw);
    unavailableError = "";
    emit();
    void syncShot(current.capture);
  }

  async function refresh() {
    if (disposed) return;
    try {
      const response = await transport.request("GET", "/api/deck/status?pane=1");
      if (disposed) return;
      if (response.status === 200 && response.body && typeof response.body === "object") {
        applyState(response.body as Partial<DeviceState>);
        return;
      }
      if (response.status >= 500) {
        unavailableError = "Device unavailable";
        emit();
        return;
      }
      unavailableError = readErrorMessage(response.body, "Device unavailable");
      emit();
    } catch {
      if (disposed) return;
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
    if (!running || disposed) return;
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
    } else if (running && !disposed) {
      void refresh().finally(() => {
        scheduleNext();
      });
    }
  }

  function start() {
    if (running || disposed) return;
    running = true;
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
    clearTimer();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", handleVisibility);
    }
  }

  function dispose() {
    disposed = true;
    stop();
    revokeShotUrl();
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
        unavailableError = "Device unavailable";
        emit();
        throw new Error("Device unavailable");
      }
      if (
        response.status === 200 &&
        response.body &&
        typeof response.body === "object" &&
        "state" in response.body &&
        response.body.state &&
        typeof response.body.state === "object"
      ) {
        applyState(response.body.state as Partial<DeviceState>);
        scheduleNext();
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Own HTTP polling lifecycle and blob URL cleanup while mounted.
  useEffect(() => {
    port.start();
    return () => {
      port.dispose();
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
  return (
    <ConnectedDevices
      transport={activeTransport}
      pollActiveMs={pollActiveMs}
      pollIdleMs={pollIdleMs}
    >
      {children}
    </ConnectedDevices>
  );
}

export default DevicesProvider;
