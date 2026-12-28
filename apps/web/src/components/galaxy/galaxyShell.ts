import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { resolvePostMessageOrigin } from "../../lib/gamepadNav";

export interface GalaxyCapabilityEnvironment {
  readonly environmentId: EnvironmentId;
  readonly connection: { readonly phase: string };
  readonly serverConfig: {
    readonly environment: {
      readonly capabilities: {
        readonly galaxyBoard?: boolean | undefined;
      };
    };
  } | null;
}

export type IndexGalaxyLandingDecision = "galaxy";

export type GalaxyShellOpenMessage =
  | {
      readonly type: "sg-shell-open";
      readonly target: "chat" | "new-chat" | "settings" | "usage";
      readonly open?: boolean;
    }
  /** Opens one chat, such as the one that works on a ticket. */
  | {
      readonly type: "sg-shell-open";
      readonly target: "thread";
      readonly threadRef: ScopedThreadRef;
    };

export interface GalaxyBoardStatusMessage {
  readonly type: "sg-board-status";
  readonly status: "unreachable";
  readonly origin?: string;
}

export function environmentSupportsGalaxyBoard(
  environment: GalaxyCapabilityEnvironment | null | undefined,
): boolean {
  return environment?.serverConfig?.environment.capabilities.galaxyBoard === true;
}

export function hasGalaxyBoardCapability(input: {
  readonly environments: ReadonlyArray<GalaxyCapabilityEnvironment>;
  readonly connectedEnvironmentIds: ReadonlyArray<EnvironmentId>;
  readonly primary: GalaxyCapabilityEnvironment | null;
}): boolean {
  if (environmentSupportsGalaxyBoard(input.primary)) return true;
  return input.environments.some(
    (entry) =>
      input.connectedEnvironmentIds.includes(entry.environmentId) &&
      environmentSupportsGalaxyBoard(entry),
  );
}

/**
 * In the GE-first shell, `/` always lands on `/galaxy` instead of falling back to legacy T3 chat
 * drafts.
 */
export function resolveIndexGalaxyLanding(_input: {
  readonly environments: ReadonlyArray<GalaxyCapabilityEnvironment>;
  readonly connectedEnvironmentIds: ReadonlyArray<EnvironmentId>;
  readonly primary: GalaxyCapabilityEnvironment | null;
  readonly expectsPrimary: boolean;
  readonly timedOut: boolean;
}): IndexGalaxyLandingDecision {
  return "galaxy";
}

export function parseGalaxyShellOpenMessage(data: unknown): GalaxyShellOpenMessage | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  if (record.type !== "sg-shell-open") return null;
  if (record.target === "thread") {
    const { environmentId, threadId } = record;
    if (typeof environmentId !== "string" || environmentId.length === 0) return null;
    if (typeof threadId !== "string" || threadId.length === 0) return null;
    return {
      type: "sg-shell-open",
      target: "thread",
      threadRef: {
        environmentId: EnvironmentId.make(environmentId),
        threadId: ThreadId.make(threadId),
      },
    };
  }
  if (
    record.target !== "chat" &&
    record.target !== "new-chat" &&
    record.target !== "settings" &&
    record.target !== "usage"
  ) {
    return null;
  }
  return typeof record.open === "boolean"
    ? { type: "sg-shell-open", target: record.target, open: record.open }
    : { type: "sg-shell-open", target: record.target };
}

export function parseGalaxyBoardStatusMessage(data: unknown): GalaxyBoardStatusMessage | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  if (record.type !== "sg-board-status" || record.status !== "unreachable") return null;
  return typeof record.origin === "string" && record.origin.length > 0
    ? { type: "sg-board-status", status: "unreachable", origin: record.origin }
    : { type: "sg-board-status", status: "unreachable" };
}

const TICKET_ID = /^[A-Z]{2,6}-\d{1,6}$/;
const TICKET_NAME_MAX_LENGTH = 300;

/** The board's names for its tickets, by ticket number: `{ type: "sg-ticket-names", names }`. */
export function parseGalaxyTicketNames(data: unknown): ReadonlyMap<string, string> | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  if (record.type !== "sg-ticket-names") return null;
  if (!record.names || typeof record.names !== "object") return null;
  const names = new Map<string, string>();
  for (const [id, name] of Object.entries(record.names)) {
    if (!TICKET_ID.test(id) || typeof name !== "string" || name.trim() === "") continue;
    names.set(id, name.trim().slice(0, TICKET_NAME_MAX_LENGTH));
  }
  return names;
}

export interface GalaxyShellHandlers {
  readonly chatOpen: boolean;
  readonly setChatOpen: (open: boolean) => void;
  readonly openSettings: () => void;
  readonly openUsage: () => void;
  readonly openNewChat: () => void;
  readonly openThread: (threadRef: ScopedThreadRef) => void;
}

/** Dispatches a validated `sg-shell-open` message onto the GE-first shell controls. */
export function applyGalaxyShellOpenMessage(
  message: GalaxyShellOpenMessage,
  handlers: GalaxyShellHandlers,
): void {
  switch (message.target) {
    case "chat":
      handlers.setChatOpen(message.open ?? !handlers.chatOpen);
      break;
    case "new-chat":
      handlers.openNewChat();
      break;
    case "settings":
      handlers.openSettings();
      break;
    case "thread":
      handlers.openThread(message.threadRef);
      break;
    case "usage":
      handlers.openUsage();
      break;
  }
}

/**
 * Verifies an inbound postMessage came directly from the active Galaxy board iframe and matches
 * the iframe's expected origin (or the current window's origin when the iframe has no explicit src).
 */
export function isTrustedGalaxyFrameEvent(
  event: Pick<MessageEvent, "origin" | "source">,
  iframe: Pick<HTMLIFrameElement, "contentWindow" | "src"> | null,
  currentHref: string,
): boolean {
  if (!iframe || !iframe.contentWindow) return false;
  if (event.source !== iframe.contentWindow) return false;
  const expectedOrigin = resolvePostMessageOrigin(iframe.src, currentHref);
  if (expectedOrigin !== "*") {
    return event.origin === expectedOrigin;
  }
  try {
    const currentOrigin = new URL(currentHref).origin;
    return currentOrigin !== "null" && event.origin === currentOrigin;
  } catch {
    return false;
  }
}
