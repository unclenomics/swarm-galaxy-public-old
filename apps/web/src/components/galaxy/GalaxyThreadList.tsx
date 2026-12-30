import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";

import type { ThreadRouteTarget } from "../../threadRoutes";
import { GalaxyChatList } from "./GalaxyChatList";
import type { GalaxyOpenPlace } from "./GalaxyChatList.logic";

export type GalaxyThreadStatusKind = "running" | "waiting" | "error" | "idle";

const RUNNING_STATUSES = new Set(["preparing", "queued", "starting", "running"]);
const ERROR_STATUSES = new Set(["failed", "error"]);

/** Maps a thread shell's runtime state to a compact status dot category. */
export function deriveThreadStatusKind(
  thread: Pick<EnvironmentThreadShell, "hasPendingApprovals" | "hasPendingUserInput" | "source">,
): GalaxyThreadStatusKind {
  if (
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.source.pendingRuntimeRequest !== null ||
    thread.source.status === "waiting"
  ) {
    return "waiting";
  }
  if (RUNNING_STATUSES.has(thread.source.status)) {
    return "running";
  }
  if (ERROR_STATUSES.has(thread.source.status)) {
    return "error";
  }
  return "idle";
}

export function galaxyThreadKeyOf(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "id">,
): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

export type { GalaxyOpenPlace };

export interface GalaxyThreadListProps {
  /** Opens a chat from the list. A draft opens the same way. */
  readonly onOpen: (chat: ThreadRouteTarget, place: GalaxyOpenPlace) => void;
  /** The key of the chat in use, or null. */
  readonly activeThreadKey: string | null;
  /** The keys of every chat in a pane, in pane order. */
  readonly openThreadKeys: ReadonlyArray<string>;
  readonly visibleThreadKeys?: ReadonlyArray<string>;
  /** Shows icons only. */
  readonly folded: boolean;
  /** Left out where the list has no room beside the chats, so it cannot be folded. */
  readonly onFoldedChange?: ((folded: boolean) => void) | undefined;
  readonly visible: boolean;
  /** Ticket names by ticket number, which worker chats show in place of the codes in their title. */
  readonly ticketNames?: ReadonlyMap<string, string> | undefined;
  readonly onNewChat: () => void;
  readonly onClose: () => void;
}

/** The chat list of Swarm Galaxy. */
export function GalaxyThreadList(props: GalaxyThreadListProps) {
  return <GalaxyChatList {...props} />;
}
