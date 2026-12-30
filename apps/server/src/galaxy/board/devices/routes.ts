import type * as NodeSqlite from "node:sqlite";
import {
  parseControl,
  type BoardDeviceCommand,
  type DeckBackend,
  type DeckHttpResponse,
  type DeckRouteContext,
  type DeckRouteDefinition,
  type DeckRouteRequest,
} from "../../../../../../packages/contracts/src/galaxy/board/devices/index.ts";
import type { BoardSession } from "../writer.ts";
import { createFixturePng } from "./fakeBackend.ts";
import { countPendingDeviceRequests, readDevices } from "./operations.ts";

function jsonResponse(status: number, body: unknown): DeckHttpResponse {
  return { status, contentType: "application/json", body };
}

function getHeader(
  headers: Readonly<Record<string, string | undefined>> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value;
  }
  return undefined;
}

function guardRoute(
  expectedMethod: "GET" | "POST",
  expectedPath: string,
  context: DeckRouteContext,
  request: DeckRouteRequest,
): DeckHttpResponse | null {
  const url = new URL(request.path, "https://fixture.invalid");
  if (url.pathname !== expectedPath) {
    return jsonResponse(404, { ok: false, error: "Unknown Deck route" });
  }
  const method = request.method.toUpperCase();
  if (method !== expectedMethod) {
    return jsonResponse(405, { ok: false, error: "Method not allowed" });
  }
  if (expectedMethod === "POST") {
    const origin = getHeader(request.headers, "origin");
    const allowedOrigin = request.allowedOrigin ?? "https://fixture.invalid";
    if (origin && origin !== allowedOrigin) {
      return jsonResponse(403, { ok: false, error: "Cross-origin request refused" });
    }
  }
  // Session authority/pairing/actor/grants come strictly from context.session, never request input.
  const session = context?.session;
  if (
    !session ||
    session.authority !== true ||
    session.paired !== true ||
    typeof session.actor !== "string" ||
    !session.actor.trim() ||
    typeof session.grants?.has !== "function"
  ) {
    return jsonResponse(403, { ok: false, error: "Access denied" });
  }
  if (expectedMethod === "GET" && !session.grants.has("devices/read")) {
    return jsonResponse(403, { ok: false, error: "Access denied" });
  }
  return null;
}

export function validateDeckRoutes(routes: readonly DeckRouteDefinition[]): void {
  const seen = new Set<string>();
  for (const route of routes) {
    if (route.method !== "GET" && route.method !== "POST") {
      throw new Error("Unsupported Deck route method: " + String(route.method));
    }
    if (!route.path.startsWith("/") || route.path.includes("?")) {
      throw new Error("Invalid Deck route path: " + route.path);
    }
    if (seen.has(route.path)) {
      throw new Error("Duplicate Deck route path: " + route.path);
    }
    seen.add(route.path);
  }
}

export const deckRoutes: readonly DeckRouteDefinition[] = [
  {
    method: "GET",
    path: "/api/deck/status",
    handle(context, request) {
      const denied = guardRoute("GET", "/api/deck/status", context, request);
      if (denied) return denied;
      const db = context.db as NodeSqlite.DatabaseSync;
      const url = new URL(request.path, "https://fixture.invalid");
      const state = readDevices(db, context.session.actor);
      const online =
        state.online && !state.suspended && (context.backend ? context.backend.isOnline() : true);
      if (url.searchParams.get("pane") === "1") {
        return jsonResponse(200, { ok: true, ...state, online });
      }
      return jsonResponse(200, {
        ok: true,
        online,
        suspended: state.suspended,
        revision: state.revision,
        minimize: state.minimized,
        shot: state.shot,
      });
    },
  },
  {
    method: "GET",
    path: "/api/deck/drive",
    handle(context, request) {
      const denied = guardRoute("GET", "/api/deck/drive", context, request);
      if (denied) return denied;
      const db = context.db as NodeSqlite.DatabaseSync;
      const state = readDevices(db, context.session.actor);
      const pending = countPendingDeviceRequests(db, context.session.actor, "drive-queue");
      return jsonResponse(200, {
        ok: true,
        state: state.queue > 0 || pending > 0 ? "queued" : "idle",
        pending,
        queued: state.queue,
        message: state.message,
      });
    },
  },
  {
    method: "GET",
    path: "/api/deck/pull",
    handle(context, request) {
      const denied = guardRoute("GET", "/api/deck/pull", context, request);
      if (denied) return denied;
      const db = context.db as NodeSqlite.DatabaseSync;
      const state = readDevices(db, context.session.actor);
      if (state.capture === null) {
        return jsonResponse(404, {
          ok: false,
          available: false,
          error: "No Steam Deck screenshot yet",
        });
      }
      return jsonResponse(200, {
        ok: true,
        available: true,
        at: state.capture,
        lastPullAt: state.lastPullAt,
        width: state.shot.width,
        height: state.shot.height,
        url: state.shot.url,
        fixture: true,
      });
    },
  },
  {
    method: "GET",
    path: "/api/deck/shot",
    handle(context, request) {
      const denied = guardRoute("GET", "/api/deck/shot", context, request);
      if (denied) return denied;
      const db = context.db as NodeSqlite.DatabaseSync;
      const url = new URL(request.path, "https://fixture.invalid");
      const state = readDevices(db, context.session.actor);
      const requestedAt = url.searchParams.get("at");
      if (
        state.capture === null ||
        (requestedAt !== null && requestedAt !== String(state.capture))
      ) {
        return jsonResponse(404, { ok: false, error: "No Steam Deck screenshot yet" });
      }
      const png = context.backend
        ? context.backend.getSnapshotPng(state.capture)
        : createFixturePng(1280, 800);
      if (!png) {
        return jsonResponse(404, { ok: false, error: "No Steam Deck screenshot yet" });
      }
      return { status: 200, contentType: "image/png", body: png };
    },
  },
  {
    method: "POST",
    path: "/api/deck/control",
    handle(context, request) {
      const denied = guardRoute("POST", "/api/deck/control", context, request);
      if (denied) return denied;
      const body = request.body;
      if (
        !body ||
        typeof body !== "object" ||
        !("action" in body) ||
        !("requestId" in body) ||
        typeof body.requestId !== "string" ||
        !body.requestId.trim() ||
        !("revision" in body) ||
        typeof body.revision !== "number" ||
        !Number.isFinite(body.revision)
      ) {
        return jsonResponse(400, { ok: false, error: "Invalid control" });
      }
      let operation: BoardDeviceCommand["operation"];
      try {
        operation = parseControl(body.action);
      } catch (error) {
        return jsonResponse(400, {
          ok: false,
          error: error instanceof Error ? error.message : "Unknown device control",
        });
      }
      if (!context.session.grants.has("devices/" + operation)) {
        return jsonResponse(403, { ok: false, error: "Access denied" });
      }
      try {
        const event = context.write(context.session, {
          feature: "devices",
          operation,
          requestId: body.requestId,
          input: { revision: body.revision },
        });
        if (!context.session.grants.has("devices/read")) {
          return jsonResponse(200, { ok: true, event });
        }
        const state = readDevices(context.db as NodeSqlite.DatabaseSync, context.session.actor);
        return jsonResponse(200, { ok: true, event, state });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Control failed";
        if (/Access denied/i.test(message)) {
          return jsonResponse(403, { ok: false, error: message });
        }
        if (/Device state changed|Request ID conflict/i.test(message)) {
          return jsonResponse(409, { ok: false, error: message });
        }
        if (
          /Wake the Deck first|Take a snapshot first|Invalid request ID|Missing device revision|Unknown device control/i.test(
            message,
          )
        ) {
          return jsonResponse(400, { ok: false, error: message });
        }
        return jsonResponse(500, { ok: false, error: message });
      }
    },
  },
];

export default deckRoutes;

export function dispatchDeckRoutes(
  routes: readonly DeckRouteDefinition[],
  context: DeckRouteContext,
  request: DeckRouteRequest,
): DeckHttpResponse {
  validateDeckRoutes(routes);
  const url = new URL(request.path, "https://fixture.invalid");
  const method = request.method.toUpperCase();
  const route = routes.find((candidate) => candidate.path === url.pathname);
  if (!route) {
    return jsonResponse(404, { ok: false, error: "Unknown Deck route" });
  }
  if (route.method !== method) {
    return jsonResponse(405, { ok: false, error: "Method not allowed" });
  }
  return route.handle(context, request);
}

export function deckRequest(
  db: NodeSqlite.DatabaseSync,
  session: BoardSession,
  write: (session: BoardSession, command: BoardDeviceCommand) => number,
  method: string,
  path: string,
  body?: unknown,
  options?: {
    readonly backend?: DeckBackend;
    readonly headers?: Readonly<Record<string, string | undefined>>;
    readonly allowedOrigin?: string;
  },
): DeckHttpResponse {
  return dispatchDeckRoutes(
    deckRoutes,
    { db, session, write, backend: options?.backend },
    {
      method,
      path,
      body,
      headers: options?.headers,
      allowedOrigin: options?.allowedOrigin,
    },
  );
}
