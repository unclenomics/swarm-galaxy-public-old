import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useQuietThreadShell } from "../../state/entities";
import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { resolveSidebarThreadStatus, ThreadTopStatusLabel } from "../sidebar/SidebarThreadRow";

/** What a chat is doing now, in the words the chat list uses. Nothing for a chat not known here. */
export function GalaxyChatStatus({
  threadRef,
  className,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly className?: string;
}) {
  const gt = useGT();
  const thread = useQuietThreadShell(threadRef);
  const now = useNowMinute();
  const visitedAt = useUiStateStore(
    (state) => state.threadLastVisitedAtById[scopedThreadKey(threadRef)],
  );
  if (thread === null) return null;
  const { status, topStatus } = resolveSidebarThreadStatus(
    thread,
    resolveThreadLastVisitedAt(thread.lastVisitedAt, visitedAt),
    threadWokeAt(thread, { now }),
    gt,
  );
  return (
    <span className={className} data-chat-status="">
      {topStatus !== null ? (
        <ThreadTopStatusLabel topStatus={topStatus} status={status} thread={thread} />
      ) : (
        <span className="text-muted-foreground">
          {thread.settledOverride === "settled"
            ? gt({ context: "a chat whose work is finished" })`Done`
            : gt({ context: "a chat that is not working on anything" })`Idle`}
        </span>
      )}
    </span>
  );
}
